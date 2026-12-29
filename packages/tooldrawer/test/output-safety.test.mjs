// Output-path safety: no tool writes over its input or silently replaces an
// existing file, plus redirect limits on model downloads and MCP shutdown.
// Uses clean-audio on a tiny WAV, which runs bundled RNNoise with no network.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs, { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { fetchWithAllowedRedirects } from "../src/core/assets.mjs";
import { compositionFor } from "../src/core/composition.mjs";
import { ToolError } from "../src/core/errors.mjs";
import { assertOutputPathAllowed, localPath, resolveOutputPath, withOutputGroup, writeOutputFile } from "../src/core/io.mjs";

const BIN_PATH = fileURLToPath(new URL("../bin/tooldrawer.mjs", import.meta.url));
const ENV = { ...process.env, TOOLDRAWER_DIAGNOSTICS: "0" };
function tinyWav() {
  const n = 4800, buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(48000, 24); buf.writeUInt32LE(96000, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  return buf;
}
const WAV_BYTES = tinyWav();

function runCli(args, { cwd, env = ENV } = {}) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [BIN_PATH, ...args, "--json"], { timeout: 30_000, cwd, env }, (error, stdout) => {
      if (error?.killed) return reject(new Error(`timed out: ${args.join(" ")}`));
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, json: JSON.parse(stdout.trim()) });
    });
  });
}

describe("output path safety", () => {
  let dir;
  let clip;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "tooldrawer-outsafe-"));
    clip = path.join(dir, "clip.wav");
    await writeFile(clip, WAV_BYTES);
  });

  after(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("finishes and saves when whoever reads its output has gone", async () => {
    const outputPath = path.join(dir, "unread.wav");
    for (const [args, expected] of [[["clean-audio", clip, "-o", outputPath], 0], [["speak", "--nope"], 2]]) {
      const child = spawn(process.execPath, [BIN_PATH, ...args], { env: ENV, stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
      child.stdout.destroy();
      child.stderr.destroy();
      assert.equal(await new Promise((resolve) => child.on("exit", resolve)), expected, args.join(" "));
    }
    assert.ok((await readFile(outputPath)).length > 44);
  });

  it("reads ~/ and file:// paths", () => {
    assert.equal(localPath("~/a b.wav"), path.join(os.homedir(), "a b.wav"));
    assert.equal(localPath(pathToFileURL(clip).href), clip);
    assert.equal(localPath("clip.wav"), path.resolve("clip.wav"));
    assert.equal(localPath("~other/clip.wav"), path.resolve("~other/clip.wav"));
    assert.throws(() => localPath("file://elsewhere.example/clip.wav"), { code: "invalid_input" });
  });

  it("refuses to collapse a symlink followed by .. into a different folder", {
    skip: process.platform === "win32" && "Windows resolves .. before traversing links",
  }, async () => {
    const cwd = await mkdtemp(path.join(dir, "parent-"));
    const actual = path.join(cwd, "nested");
    await mkdir(path.join(actual, "child"), { recursive: true });
    await symlink(path.join(actual, "child"), path.join(cwd, "linked"), "dir");
    const neighbor = path.join(cwd, "out.wav");
    const intended = path.join(actual, "out.wav");
    await writeFile(neighbor, "keep neighbor");
    await writeFile(intended, "keep original");
    const { code, json } = await runCli(["clean-audio", clip, "-o", "linked/../out.wav", "--overwrite", "--offline"], { cwd });
    assert.equal(code, 2);
    assert.match(json.error.message, /symbolic link/);
    assert.equal(await readFile(neighbor, "utf8"), "keep neighbor");
    assert.equal(await readFile(intended, "utf8"), "keep original");
    assert.equal(localPath(cwd + "/nested/child/../out.wav"), intended);
    assert.equal(localPath(cwd + "/linked/new.wav"), path.join(cwd, "linked", "new.wav"));
  });

  it("rejects remote URLs without making a local folder out of the scheme", async () => {
    const cwd = await mkdtemp(path.join(dir, "local-only-"));
    for (const url of ["https://example.com/private.wav", "s3://bucket.example/private.wav"]) {
      const { code, json } = await runCli(["clean-audio", clip, "-o", url, "--offline"], { cwd });
      assert.equal(code, 2);
      assert.equal(json.error.code, "invalid_input");
      assert.doesNotMatch(JSON.stringify(json.error), /private|example/);
      assert.throws(() => localPath(url), { code: "invalid_input" });
    }
    assert.deepEqual(await readdir(cwd), []);
    assert.equal(localPath("C://music/take.wav"), path.resolve("C://music/take.wav"));
    assert.equal(localPath("a:b.wav"), path.resolve("a:b.wav"));
  });

  for (const command of ["upscale", "cutout"]) {
    it(`${command} keeps damaged picture names and contents out of decoder errors`, async () => {
      const input = path.join(dir, "private-name 旅.png");
      await writeFile(input, "private-content");
      const { code, json } = await runCli([command, input, "--offline"]);
      assert.equal(code, 2);
      assert.match(json.error.hint, /PNG/);
      assert.doesNotMatch(JSON.stringify(json.error), /private-name|private-content/);
    });
  }

  it("saves under the file type a tool makes", async () => {
    const at = (name) => resolveOutputPath(clip, name && path.join(dir, name), "wav", "-clean");
    assert.equal(at(), path.join(dir, "clip-clean.wav"));
    assert.equal(at("done.WAV"), path.join(dir, "done.WAV"));
    assert.throws(() => at("done.wav "), { code: "invalid_input", message: /whitespace/ });
    assert.equal(resolveOutputPath(clip, " done.wav", "wav"), path.resolve(" done.wav"));
    assert.equal(at("done"), path.join(dir, "done.wav"));
    assert.equal(at("take v1.2"), path.join(dir, "take v1.2.wav"));
    assert.throws(() => at("done.mp3"), (err) =>
      err.code === "invalid_input" && /saves WAV files, not MP3/.test(err.message) && err.hint.includes(".wav") && !JSON.stringify(err).includes("done"));
    assert.throws(() => resolveOutputPath(clip, dir, "wav"), /is a directory/);
    assert.throws(() => resolveOutputPath(clip, "new-folder/", "wav"), /is a directory/);
  });

  it("a destination that cannot be resolved gets a private, actionable error", {
    skip: process.platform === "win32" && "requires POSIX file name limits and symlinks",
  }, async () => {
    const loop = path.join(dir, "private-loop.wav");
    await symlink(loop, loop);
    for (const [target, fix] of [[loop, /different folder/], [path.join(dir, "private-" + "x".repeat(260) + ".wav"), /shorter file name/]]) {
      const { code, json } = await runCli(["clean-audio", clip, "-o", target, "--offline"]);
      assert.equal(code, 2);
      assert.match(json.error.hint, fix);
      assert.doesNotMatch(JSON.stringify(json), /private-/);
    }
  });

  it("transcribe never replaces the trimmed sibling of an ambiguous output", async () => {
    const { transcribe } = await import("../src/tools/transcribe.mjs");
    const taken = path.join(dir, "taken.srt");
    await writeFile(taken, "kept");
    for (const outputPath of [taken + " ", pathToFileURL(taken).href + "%20"]) {
      await assert.rejects(transcribe({ inputPath: clip, offline: true, outputPath, overwrite: true }),
        { code: "invalid_input", message: /whitespace/ });
    }
    await assert.rejects(transcribe({ inputPath: clip, offline: true, outputPath: "" }), { code: "invalid_input" });
    assert.equal(await readFile(taken, "utf8"), "kept");
  });

  it("CLI overwrite uses the exact name, even beside a similar file", async () => {
    const cwd = await fs.realpath(await mkdtemp(path.join(dir, "Café 雪 ☃-")));
    const taken = path.join(cwd, "take.wav");
    const url = pathToFileURL(taken).href;
    const save = out => runCli(["clean-audio", clip, "-o", out, "--offline", "--overwrite"], { cwd });
    await writeFile(taken, "keep");
    for (const out of ["take.wav ", "take.wav\u3000", " ", "", "take.wav/.",
      ...(process.platform === "win32" ? [] : ["take.wav/../take.wav"]),
      url + "%20", url + "#2.wav", url + "?copy.wav", url + "/."]) {
      const { code, json } = await save(out);
      assert.equal(code, 2, out);
      assert.equal(json.error.code, "invalid_input");
      assert.ok(json.error.hint);
      assert.equal(await readFile(taken, "utf8"), "keep");
    }
    const { code, json } = await save(" take.wav");
    assert.equal(code, 0);
    assert.equal(json.path, path.join(cwd, " take.wav"));
    assert.equal((await readFile(json.path)).toString("ascii", 0, 4), "RIFF");
    assert.equal(await readFile(taken, "utf8"), "keep");
    await assert.rejects(writeOutputFile(taken, "wrong", { overwrite: true, inputPaths: [url] }), /input file/);
    assert.equal(await readFile(taken, "utf8"), "keep");
  });

  it("keeps a legal long output name intact and gives a usable error beyond the limit", async () => {
    const cwd = await fs.realpath(await mkdtemp(path.join(dir, "long-")));
    const target = path.join(cwd, "🌊" + "a".repeat(240) + ".wav");
    const out = await runCli(["clean-audio", clip, "-o", pathToFileURL(target).href, "--offline"]);
    assert.equal(out.code, 0, JSON.stringify(out.json));
    assert.equal(out.json.path, target);
    const bytes = await readFile(target);
    assert.equal(bytes.length, out.json.bytes);
    const invalid = await runCli(["clean-audio", clip, "-o", path.join(cwd, "b".repeat(300) + ".wav"), "--offline"]);
    assert.equal(invalid.code, 2);
    assert.match(invalid.json.error.hint, /shorter/i);
    assert.deepEqual(await readdir(cwd), [path.basename(target)]);
    assert.deepEqual(await readFile(target), bytes);
  });

  it("shortens only generated names that would exceed the file system limit", async () => {
    const cwd = await mkdtemp(path.join(dir, "derived-"));
    const common = "🎤Café" + "a".repeat(240);
    const names = [];
    for (const tail of ["a", "b"]) {
      const input = path.join(cwd, common + tail + ".wav");
      await writeFile(input, WAV_BYTES);
      const target = resolveOutputPath(input, undefined, "wav", "-clean");
      assert.equal(resolveOutputPath(input, undefined, "wav", "-clean"), target);
      assert.match(path.basename(target).normalize("NFC"), /^🎤Caféa+-[0-9a-f]{12}-clean\.wav$/);
      assert.ok(Buffer.byteLength(path.basename(target)) <= 255);
      for (const alias of [input.normalize("NFD"), input.replace("Café", "café")]) {
        if (await fs.realpath(alias).catch(() => null) === await fs.realpath(input)) {
          assert.equal(resolveOutputPath(alias, undefined, "wav", "-clean"), target);
        }
      }
      await writeOutputFile(target, WAV_BYTES, { inputPaths: [input] });
      assert.deepEqual(await readFile(target), WAV_BYTES);
      await assert.rejects(writeOutputFile(target, "other"), /already exists/);
      names.push(target);
    }
    assert.notEqual(names[0], names[1]);
  });

  it("chooses one export when two spellings of a source straddle the filename limit", async () => {
    for (const form of ["NFC", "NFD"]) {
      const cwd = await mkdtemp(path.join(dir, "boundary-"));
      const stem = "Café" + "a".repeat(241);
      const source = path.join(cwd, stem.normalize(form) + ".wav");
      const other = path.join(cwd, stem.normalize(form === "NFD" ? "NFC" : "NFD") + ".wav");
      await writeFile(source, WAV_BYTES);
      const same = await fs.realpath(other).catch(() => null) === await fs.realpath(source);
      if (!same) await writeFile(other, WAV_BYTES, { flag: "wx" });
      const saveAs = file => resolveOutputPath(file, undefined, "wav", "-clean");
      assert.equal(saveAs(source) === saveAs(other), same);
    }
  });

  it("speak protects --text-file and its aliases before looking for a model", async () => {
    const script = path.join(dir, "Café 旅.wav");
    const text = "Keep this script.";
    await writeFile(script, text);
    const targets = [script, path.join(dir, "hard link.wav")];
    await link(script, targets[1]);
    if (process.platform !== "win32") {
      targets.push(path.join(dir, "symbolic link.wav"));
      await symlink(script, targets.at(-1));
    }
    for (const target of targets) {
      const { code, json } = await runCli([
        "speak", "--text-file", pathToFileURL(script).href, "-o", target, "--overwrite", "--offline",
      ], { env: { ...ENV, TOOLDRAWER_CACHE_DIR: path.join(dir, "empty"), QA_MODEL_DIR: path.join(dir, "no-fallback") } });
      assert.equal(code, 2, JSON.stringify(json));
      assert.match(json.error.message, /input file/);
      assert.equal(await readFile(target, "utf8"), text);
      assert.equal(await readFile(script, "utf8"), text);
    }
  });

  it("speak without a path checks the current folder first", {
    skip: (process.getuid?.() === 0 || process.platform === "win32") && "needs a folder this user cannot write to",
  }, async () => {
    const locked = path.join(dir, "locked-cwd");
    await mkdir(locked);
    await chmod(locked, 0o500);
    const { json } = await runCli(["speak", "Hi.", "--offline"], { cwd: locked, env: { ...ENV, TOOLDRAWER_CACHE_DIR: path.join(dir, "no-models") } });
    assert.match(json.error.message, /Cannot save in this folder/);
  });

  it("refuses a folder it cannot write to before any slow work", async () => {
    const locked = path.join(dir, "locked");
    await mkdir(locked);
    await chmod(locked, 0o500);
    const folders = [path.join(clip, "sub")];
    if (process.getuid?.() !== 0 && process.platform !== "win32") folders.push(locked, path.join(locked, "new"));
    for (const folder of folders) {
      await assert.rejects(assertOutputPathAllowed(path.join(folder, "x.wav")), (err) =>
        err.code === "invalid_input" && /Cannot save in this folder/.test(err.message) && !JSON.stringify(err).includes(folder) && Boolean(err.hint));
      const { code, json } = await runCli(["speak", "hi", "-o", path.join(folder, "x.wav")]);
      assert.equal(code, 2);
      assert.match(json.error.message, /Cannot save in this folder/);
      assert.equal(json.source, undefined, "no model was looked up");
    }
    await chmod(locked, 0o700);
    const nested = path.join(locked, "a", "b", "x.txt");
    assert.equal(await writeOutputFile(nested, "ok"), nested);
  });

  for (const overwrite of [false, true]) {
    it(`honors cancellation after the last chunk before ${overwrite ? "replacing" : "creating"} an output`, async () => {
      const folder = await mkdtemp(path.join(dir, "cancel-"));
      const out = path.join(folder, "recording.wav");
      if (overwrite) await writeFile(out, "original");
      const controller = new AbortController();
      async function* pieces() {
        yield Buffer.from("last chunk");
        controller.abort();
      }
      await assert.rejects(writeOutputFile(out, pieces(), { overwrite, signal: controller.signal }), { name: "AbortError" });
      assert.deepEqual(await readdir(folder), overwrite ? ["recording.wav"] : []);
      if (overwrite) assert.equal(await readFile(out, "utf8"), "original");
      await writeOutputFile(out, "retry", { overwrite });
      assert.equal(await readFile(out, "utf8"), "retry");
    });
  }

  it("keeps a valid WAV on a partial write failure or cancellation in the final check", async () => {
    const folder = await mkdtemp(path.join(dir, "replace-"));
    const out = path.join(folder, "saved.wav");
    const replacement = Buffer.from(WAV_BYTES);
    replacement.writeInt16LE(128, 44);
    await writeFile(out, WAV_BYTES);
    async function* partial() {
      yield replacement.subarray(0, 512);
      throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    }
    await assert.rejects(writeOutputFile(out, partial(), { overwrite: true }), { code: "ENOSPC" });
    assert.deepEqual(await readFile(out), WAV_BYTES);
    const stop = new AbortController();
    await assert.rejects(writeOutputFile(out, replacement, {
      overwrite: true, signal: stop.signal, beforeCommit: () => stop.abort(),
    }), { name: "AbortError" });
    assert.deepEqual(await readFile(out), WAV_BYTES);
    assert.deepEqual(await readdir(folder), ["saved.wav"]);
    await writeOutputFile(out, replacement, { overwrite: true });
    assert.deepEqual(await readFile(out), replacement);
  });

  it("discards the whole staged export when the second file runs out of space", async () => {
    const folder = await mkdtemp(path.join(dir, "stage-"));
    const audio = path.join(folder, "audio.wav"), text = path.join(folder, "words.txt");
    await writeFile(audio, WAV_BYTES);
    await writeFile(text, "First take.");
    async function* partial() {
      yield Buffer.from("Another");
      assert.deepEqual(await readFile(audio), WAV_BYTES);
      throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
    }
    const save = data => withOutputGroup({ overwrite: true }, async stage => {
      await writeOutputFile(audio, "replacement", { overwrite: true, stage });
      await writeOutputFile(text, data, { overwrite: true, stage });
    });
    await assert.rejects(save(partial()), { code: "ENOSPC" });
    assert.deepEqual(await readFile(audio), WAV_BYTES);
    assert.equal(await readFile(text, "utf8"), "First take.");
    assert.deepEqual((await readdir(folder)).sort(), ["audio.wav", "words.txt"]);
    await save("Another take.");
    assert.equal(await readFile(audio, "utf8"), "replacement");
    assert.equal(await readFile(text, "utf8"), "Another take.");
  });

  it("removes newly published files if a companion appears during a first export", async () => {
    const folder = await mkdtemp(path.join(dir, "group-"));
    const paths = ["clip.mp4", "preview.jpg", "index.json"].map(name => path.join(folder, name));
    const run = conflict => withOutputGroup({}, async stage => {
      for (const file of paths) await writeOutputFile(file, "new", { stage });
      if (conflict) await writeFile(paths[2], "someone else's file");
    });
    await assert.rejects(run(true), /already exists/);
    assert.deepEqual(await readdir(folder), ["index.json"]);
    assert.equal(await readFile(paths[2], "utf8"), "someone else's file");
    await rm(paths[2]);
    await run(false);
    for (const file of paths) assert.equal(await readFile(file, "utf8"), "new");
    assert.equal((await readdir(folder)).length, paths.length);
  });

  // Faults affect only the disposable export below. Real files exercise backup
  // ownership, short writes and the rename that restores the first output.
  const backupCases = {
    success: null, rollback: { code: "ENOSPC" }, full: { code: "ENOSPC" },
    cancel: { name: "AbortError" }, lateCancel: { name: "AbortError" },
    short: /backup/i, collision: { code: "EEXIST" }, symlink: { code: "ENOTSUP" },
    EACCES: { code: "EACCES" }, EPERM: { code: "EPERM" }, ENOSPC: { code: "ENOSPC" },
  };
  for (const [fault, expected] of Object.entries(backupCases)) {
    it(`protects an existing export when a backup link fails (${fault})`, async () => {
      const folder = await mkdtemp(path.join(dir, "portable-"));
      const audio = path.join(folder, "take.wav"), text = path.join(folder, "words.txt");
      const replacement = Buffer.from(WAV_BYTES);
      replacement.writeInt16LE(400, 44);
      const stop = new AbortController();
      const run = () => withOutputGroup({ overwrite: true, signal: stop.signal }, async stage => {
        await writeOutputFile(audio, replacement, { overwrite: true, stage });
        await writeOutputFile(text, "New", { overwrite: true, stage });
      });
      if (fault === "symlink") await symlink(clip, audio);
      else await writeFile(audio, WAV_BYTES);
      await writeFile(text, "Old");

      const { link, open, rename } = fs;
      const fail = code => Object.assign(new Error(code), { code });
      const denied = ["EACCES", "EPERM", "ENOSPC"].includes(fault);
      const linkError = denied ? fault : fault === "rollback" ? "EOPNOTSUPP" : "ENOTSUP";
      const canCopy = Boolean(fs.constants.O_NOFOLLOW) && !denied && fault !== "symlink";
      let backup, copied = false, published = false, readSource = false;
      fs.link = async (from, to) => {
        if (from !== audio) return link(from, to);
        backup = to;
        if (fault === "collision") await writeFile(to, "Keep this", { flag: "wx" });
        throw fail(linkError);
      };
      fs.open = async (file, ...args) => {
        if (file === audio) {
          readSource = true;
          assert.ok(args[0] & fs.constants.O_NOFOLLOW);
        }
        const handle = await open(file, ...args);
        if (file === backup) {
          copied = true;
          if (["full", "cancel", "short"].includes(fault)) {
            handle.writeFile = async data => {
              await handle.write(data.subarray(0, 32));
              if (fault === "full") throw fail("ENOSPC");
              if (fault === "cancel") stop.abort();
            };
          }
        }
        return handle;
      };
      fs.rename = async (from, to) => {
        if (to === text && fault === "rollback") throw fail("ENOSPC");
        await rename(from, to);
        if (to === audio && from !== backup) {
          published = true;
          if (fault === "lateCancel") stop.abort();
        }
      };
      syncBuiltinESMExports();
      try {
        if (!canCopy) await assert.rejects(run(), { code: linkError });
        else if (expected) await assert.rejects(run(), expected);
        else await run();
      } finally {
        Object.assign(fs, { link, open, rename });
        syncBuiltinESMExports();
      }
      assert.ok(backup);
      assert.equal(readSource, canCopy);
      assert.equal(copied, readSource && fault !== "collision");
      assert.equal(published, canCopy && ["success", "rollback", "lateCancel"].includes(fault));
      if (fault === "collision") {
        assert.equal(await readFile(backup, "utf8"), "Keep this");
        await rm(backup);
      }
      if (fault === "symlink") assert.equal(await fs.readlink(audio), clip);
      assert.deepEqual(await readFile(audio), canCopy && !expected ? replacement : WAV_BYTES);
      assert.equal(await readFile(text, "utf8"), canCopy && !expected ? "New" : "Old");
      assert.deepEqual((await readdir(folder)).sort(), ["take.wav", "words.txt"]);
    });
  }

  for (const portable of [false, true]) {
    const drive = portable ? "exclusive copies" : "hard links";
    it(`keeps concurrent changes before publication and during rollback with ${drive}`, async t => {
      if (portable && !fs.constants.O_NOFOLLOW) return t.skip("needs fs.constants.O_NOFOLLOW for a portable backup copy");
      for (const [index, action] of [[0, "edit"], [1, "edit"], [1, "replace"], [1, "create"],
        [2, "edit"], [2, "replace"], [2, "create"]]) {
        const folder = await mkdtemp(path.join(dir, "race-"));
        const paths = ["a", "b", "c"].map(name => path.join(folder, name));
        const changed = paths[index];
        for (const file of paths) {
          if (action === "create" && file === changed) continue;
          await writeFile(file, "old!");
          await chmod(file, 0o640);
          await fs.utimes(file, 1234567890, 1234567890);
        }
        const { link, rename } = fs;
        if (portable) fs.link = async () => { throw Object.assign(new Error("No links"), { code: "ENOTSUP" }); };
        fs.rename = async (from, to) => {
          if (index === 0 && to === paths[2]) throw Object.assign(new Error("Disk full"), { code: "ENOSPC" });
          await rename(from, to);
          if (to !== paths[0] || !from.endsWith(".tmp")) return;
          if (action === "replace") {
            await writeFile(path.join(folder, "other"), "EDIT");
            await rename(path.join(folder, "other"), changed);
          } else {
            await writeFile(changed, "EDIT", { flag: action === "create" ? "wx" : "w" });
            // Even on a drive with coarse timestamps this is a distinct version.
            await fs.utimes(changed, 1234567900, 1234567900);
          }
        };
        syncBuiltinESMExports();
        let failure;
        try {
          const run = withOutputGroup({ overwrite: true }, async stage => {
            for (const file of paths) await writeOutputFile(file, "new!", { overwrite: true, stage });
          });
          await assert.rejects(run, err => { failure = err; return true; });
        } finally {
          Object.assign(fs, { link, rename });
          syncBuiltinESMExports();
        }
        for (const file of paths) {
          assert.equal(await readFile(file, "utf8"), file === changed ? "EDIT" : "old!");
          if (file !== changed) {
            const info = await fs.stat(file);
            if (process.platform !== "win32") assert.equal(info.mode & 0o777, 0o640);
            assert.equal(info.mtimeMs, 1234567890000);
          }
        }
        const extras = (await readdir(folder)).filter(name => !paths.includes(path.join(folder, name)));
        if (index === 0) {
          assert.equal(extras.length, 1);
          const backup = path.join(folder, extras[0]);
          assert.ok(failure.hint.includes(backup) && failure.hint.includes(changed));
          assert.equal(await readFile(backup, "utf8"), "old!");
        } else {
          assert.equal(failure.code, "invalid_input");
          assert.deepEqual(extras, []);
        }
      }
    });

    it(`never clobbers a file created at the last instant with ${drive}`, async () => {
      const folder = await mkdtemp(path.join(dir, "create-"));
      const target = path.join(folder, "new.txt");
      const { link, open } = fs;
      const other = () => writeFile(target, "another writer", { flag: "wx" });
      fs.link = async (from, to) => {
        if (portable) throw Object.assign(new Error("No links"), { code: "ENOTSUP" });
        if (to === target) await other();
        return link(from, to);
      };
      fs.open = async (file, ...args) => {
        if (file === target) await other();
        return open(file, ...args);
      };
      syncBuiltinESMExports();
      try {
        await assert.rejects(writeOutputFile(target, "new"), /already exists/);
      } finally {
        Object.assign(fs, { link, open });
        syncBuiltinESMExports();
      }
      assert.equal(await readFile(target, "utf8"), "another writer");
      assert.deepEqual(await readdir(folder), ["new.txt"]);
    });
  }

  for (const fault of [
    "stat", "stat-stuck", "stuck", "cancel", "cancel-sync", "edit", "edit-write", "edit-fail", "edit-close", "combined",
  ]) {
    it(`protects a fresh exclusive copy if it cannot finish (${fault})`, async () => {
      const folder = await mkdtemp(path.join(dir, "exclusive-"));
      const first = path.join(folder, "first.txt"), target = path.join(folder, "new.txt");
      await writeFile(first, "old");
      const stop = new AbortController();
      const { open, rm, rename, link } = fs;
      const fail = code => { throw Object.assign(new Error(code), { code }); };
      const edit = async () => {
        await writeFile(target, "EDIT");
        await fs.utimes(target, 1234567800, 1234567800);
      };
      fs.link = async (from, to) => to === target ? fail("ENOTSUP") : link(from, to);
      fs.rm = async (file, ...args) => {
        if (file === target && ["stat-stuck", "stuck", "cancel", "combined"].includes(fault)) fail("EACCES");
        return rm(file, ...args);
      };
      fs.rename = async (from, to) => {
        if (fault === "combined" && from.endsWith(".bak")) fail("EIO");
        return rename(from, to);
      };
      fs.open = async (file, ...args) => {
        const handle = await open(file, ...args);
        if (file !== target || args[0] !== "wx") return handle;
        if (fault.startsWith("stat")) handle.stat = async () => fail("EIO");
        if (fault === "cancel-sync") {
          handle.sync = async () => stop.abort();
        } else if (fault.startsWith("edit")) {
          const method = fault === "edit-close" ? "close" : fault === "edit-write" ? "writeFile" : "sync";
          const finish = handle[method].bind(handle);
          handle[method] = async (...args) => {
            await finish(...args);
            await edit();
            if (fault === "edit-fail") fail("EIO");
          };
        } else {
          handle.writeFile = async bytes => {
            await handle.write(bytes.subarray(0, 1));
            if (fault === "stuck") fail("ENOSPC");
            stop.abort();
          };
        }
        return handle;
      };
      syncBuiltinESMExports();
      let error;
      try {
        const signal = stop.signal;
        const run = withOutputGroup({ overwrite: true, signal }, async stage => {
          await writeOutputFile(first, "new", { overwrite: true, signal, stage });
          await writeOutputFile(target, "COPY", { overwrite: true, signal, stage });
        });
        await assert.rejects(run, err => { error = err; return true; });
      } finally {
        Object.assign(fs, { open, rm, rename, link });
        syncBuiltinESMExports();
      }
      const extras = (await readdir(folder)).filter(name => name.startsWith("."));
      if (fault === "combined") {
        assert.equal(extras.length, 1);
        const backup = path.join(folder, extras[0]);
        assert.ok(error.hint.includes(backup));
        assert.equal(await readFile(backup, "utf8"), "old");
      } else {
        assert.deepEqual(extras, []);
        assert.equal(await readFile(first, "utf8"), "old");
      }
      if (fault === "stat" || fault === "cancel-sync") {
        if (fault === "stat") assert.equal(error.code, "EIO");
        else assert.equal(error.name, "AbortError");
        await assert.rejects(readFile(target), { code: "ENOENT" });
      } else {
        if (fault === "stuck") assert.equal(error.code, "ENOSPC");
        assert.equal(await readFile(target, "utf8"), fault.startsWith("edit") ? "EDIT" : fault === "stat-stuck" ? "" : "C");
        assert.ok(error.hint?.includes(target), "the recovery hint names the unconfirmed output");
      }
    });
  }

  it("protects the reference picture from a moments report, clip or thumbnail", async () => {
    const { exportMomentClip, exportMomentThumbnail } = await import("../src/tools/find-moments-media.mjs");
    const folder = await mkdtemp(path.join(dir, "moments-inputs-"));
    const picture = path.join(folder, "reference 旅.jpg");
    const report = path.join(folder, "matches.json");
    const video = path.join(folder, "matches.mp4");
    await writeFile(picture, "keep this picture");
    await link(picture, report);
    await link(picture, video);
    const { code, json } = await runCli([
      "find-moments", clip, "--image", pathToFileURL(picture).href, "-o", report, "--overwrite", "--offline",
    ], { env: { ...ENV, TOOLDRAWER_CACHE_DIR: path.join(folder, "empty"), QA_MODEL_DIR: path.join(folder, "unused") } });
    assert.equal(code, 2);
    assert.match(json.error.message, /output path is the input file/);
    const options = { overwrite: true, inputPaths: [clip, picture] };
    await assert.rejects(exportMomentClip(clip, video, 0, 1, { ...options, seek: { frame: 0, from: 0 } }), /output path is the input file/);
    await assert.rejects(exportMomentThumbnail(clip, picture, { frame: 0, from: 0 }, options), /output path is the input file/);
    for (const file of [picture, report, video]) assert.equal(await readFile(file, "utf8"), "keep this picture");
  });

  it("protects the reframe analysis and overrides from either output", async () => {
    const { videoSource, writeExternalAnalysis } = await import("../src/core/reframe-analysis-cache.mjs");
    const folder = await mkdtemp(path.join(dir, "reframe-inputs-"));
    const video = path.join(folder, "talk.mp4");
    const analysis = path.join(folder, "分析.json");
    const overrides = path.join(folder, "changes to keep.json");
    await writeFile(video, "never decoded");
    await writeFile(overrides, "[]");
    await writeExternalAnalysis(analysis, {
      width: 1920, height: 1080, duration: 4, shots: [{ id: 0, start: 0, end: 4 }], tracks: [],
    }, await videoSource(video));
    const args = ["reframe-video", video, "--analysis-in", pathToFileURL(analysis).href,
      "--overrides-file", pathToFileURL(overrides).href, "--overwrite", "--offline"];
    for (const original of [analysis, overrides]) {
      const before = await readFile(original);
      const linked = original + ".mp4";
      await link(original, linked);
      for (const options of [["--analyze-only", "--analysis-out", original], ["-o", linked]]) {
        const { code, json } = await runCli([...args, ...options]);
        assert.equal(code, 2);
        assert.match(json.error.message, /input file/);
        assert.deepEqual(await readFile(original), before);
        assert.deepEqual(await readFile(linked), before);
      }
    }
  });

  it("keeps the older analysis file when a scenes-only run is cancelled", async () => {
    const { reframeVideo } = await import("../src/tools/reframe-video.mjs");
    const { videoSource, writeExternalAnalysis } = await import("../src/core/reframe-analysis-cache.mjs");
    const folder = await mkdtemp(path.join(dir, "analysis-"));
    const [inputPath, analysisIn, analysisOut] = ["talk.mp4", "in.json", "scenes.json"].map(name => path.join(folder, name));
    await writeFile(inputPath, "never decoded");
    const analysis = { width: 1920, height: 1080, duration: 4, shots: [{ id: 0, start: 0, end: 4 }], tracks: [] };
    await writeExternalAnalysis(analysisIn, analysis, await videoSource(inputPath));
    await writeFile(analysisOut, "original");
    const controller = new AbortController();
    const run = reframeVideo({ inputPath, analysisIn, analysisOut, analyzeOnly: true, overwrite: true, signal: controller.signal });
    controller.abort();
    await assert.rejects(run, { name: "AbortError" });
    assert.equal(await readFile(analysisOut, "utf8"), "original");
  });

  it("cancels a pending output before creating its directory", async () => {
    const pathToOutput = path.join(dir, "cancel-pending", "recording.wav");
    await assert.rejects(writeOutputFile(pathToOutput, "audio", { signal: AbortSignal.abort() }), { name: "AbortError" });
    await assert.rejects(readdir(path.dirname(pathToOutput)), { code: "ENOENT" });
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
    const same = await runCli(["clean-audio", clip, "-o", clip]);
    assert.equal(same.code, 2);
    assert.match(same.json.error.message, /output path is the input file/i);

    const alias = path.join(dir, "clip-alias.wav");
    await symlink(clip, alias);
    const viaAlias = await runCli(["clean-audio", clip, "-o", alias, "--overwrite"]);
    assert.equal(viaAlias.code, 2);
    assert.deepEqual(await readFile(clip), WAV_BYTES);

    const out = path.join(dir, "clip-clean.wav");
    await writeFile(out, "keep me\n");
    const blocked = await runCli(["clean-audio", clip, "-o", out]);
    assert.equal(blocked.code, 2);
    assert.equal(blocked.json.error.code, "invalid_input");
    assert.match(blocked.json.error.hint, /--overwrite/);
    assert.equal(await readFile(out, "utf8"), "keep me\n");

    const replaced = await runCli(["clean-audio", clip, "-o", out, "--overwrite"]);
    assert.equal(replaced.code, 0, JSON.stringify(replaced.json));
    const written = await readFile(out);
    assert.equal(written.subarray(0, 4).toString("ascii"), "RIFF");
  });

  for (const { cliName } of LOCAL_TOOLS) {
    it(`${cliName} never replaces an existing file or its own input, or saves another file type`, async () => {
      const { accepts, produces } = compositionFor(cliName);
      const folder = await mkdtemp(path.join(dir, `${cliName}-`));
      const input = path.join(folder, `in${accepts[0]}`), out = path.join(folder, `out${produces[0]}`);
      await writeFile(input, "no tool can open this");
      await writeFile(out, "keep me\n");
      // Match the reason: a tool that checks no path fails here too, because it cannot open the input.
      for (const [name, reason] of [[out, /already exists/], [`${out}.docx`, /This tool saves .* files, not DOCX\./]]) {
        const { code, json } = await runCli([cliName, input, "-o", name, "--offline"]);
        assert.match(json.error?.message ?? "it ran", reason);
        assert.ok(!JSON.stringify(json).includes(folder));
        assert.equal(code, 2);
      }
      if (accepts.includes(produces[0])) {
        const self = await runCli([cliName, out, "-o", out, "--overwrite", "--offline"]);
        assert.match(self.json.error?.message ?? "it ran", /output path is the input file/i);
        assert.ok(!JSON.stringify(self.json).includes(folder));
      }
      assert.equal(await readFile(out, "utf8"), "keep me\n");
    });
  }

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

      const out = path.join(dir, "mcp-clean.wav");
      await writeFile(out, "keep me\n");
      const blocked = await client.callTool({ name: "clean_audio", arguments: { inputPath: clip, outputPath: out } });
      assert.equal(blocked.isError, true);
      assert.ok(!JSON.stringify(blocked).includes("mcp-clean.wav"));
      assert.match(blocked.content[0].text, /already exists.*overwrite: true/);
      assert.equal(await readFile(out, "utf8"), "keep me\n");

      const self = await client.callTool({ name: "clean_audio", arguments: { inputPath: clip, outputPath: clip, overwrite: true } });
      assert.equal(self.isError, true);
      assert.ok(!JSON.stringify(self).includes(path.basename(clip)));
      assert.deepEqual(await readFile(clip), WAV_BYTES);

      const ok = await client.callTool({ name: "clean_audio", arguments: { inputPath: clip, outputPath: out, overwrite: true } });
      assert.ok(!ok.isError, JSON.stringify(ok.content));
      assert.equal((await readFile(out)).subarray(0, 4).toString("ascii"), "RIFF");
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
    const child = spawn(process.execPath, [BIN_PATH, "mcp"], { env: ENV, stdio: ["pipe", "pipe", "pipe"], timeout: 30_000, killSignal: "SIGKILL" });
    const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
    return { child, exited };
  }

  it("exits cleanly when the host closes stdin", async () => {
    const { child, exited } = startServer();
    child.stdin.end();
    assert.deepEqual(await exited, { code: 0, signal: null });
  });

  const ping = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`;

  it("exits cleanly on SIGTERM", async (t) => {
    if (process.platform === "win32") return t.skip("needs POSIX SIGTERM");
    const { child, exited } = startServer();
    // Wait until the server answers so its handlers are installed.
    child.stdin.write(ping);
    await new Promise((resolve) => child.stdout.once("data", resolve));
    child.kill("SIGTERM");
    assert.deepEqual(await exited, { code: 0, signal: null });
  });

  it("exits cleanly when the host no longer reads its replies", async () => {
    const { child, exited } = startServer();
    child.stdout.destroy();
    child.stdin.write(ping);
    assert.deepEqual(await exited, { code: 0, signal: null });
  });
});
