import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeMonoWav } from "../src/core/audio.mjs";
import { serializeError } from "../src/core/errors.mjs";
import { writeOutputFile } from "../src/core/io.mjs";
import { trackStages } from "../src/core/stage.mjs";
import { subtitles } from "../src/shared/formats.js";

const rows = [{ start: 0, end: 1.25, text: "Test café" }];
const inputs = {
  png: Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63e051b2000000a4006798d0e0980000000049454e44ae426082", "hex"),
  srt: Buffer.from(subtitles(rows)),
  vtt: Buffer.from(subtitles(rows, true)),
  wav: Buffer.from("524946462c00000057415645666d74201000000001000100803e0000007d0000020010006461746108000000018000000040ff7f", "hex"),
};

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

const expected = {
  sourceClose: "EIO", sourceBoth: "ENOSPC", syncFull: "ENOSPC", refuse: "invalid_input",
  close: "EIO", both: "ENOSPC", closeFull: "ENOSPC", cancelClose: "abort",
  throw: "EINTR", short: "error", long: "error",
};

function faults(ext, mode) {
  if (mode === "protected") return ["refuse"];
  const cases = ["ok", "EINTR", "ENOSPC", "abort", "close", "closeFull", "both", "cancelClose"];
  if (mode === "copy") cases.push("sourceClose", "sourceBoth", "syncFull");
  else if (ext === "wav") cases.push("throw", "short", "long");
  return cases;
}

async function* blocks(fault) {
  yield Float32Array.of(-1, 0);
  if (fault === "throw") fail("EINTR");
  if (fault === "short") return;
  yield Float32Array.of(0.5, 1);
  if (fault === "long") yield Float32Array.of(0);
}

// Exercise real files and real closes. Only the indicated operation reports a fault.
function inject(t, target, copy, fault, controller) {
  const { open } = fs;
  const counts = { opened: 0, closed: 0, hits: 0 };
  if (copy) t.mock.method(fs, "link", async () => fail("ENOTSUP"));
  t.mock.method(fs, "open", async (path, flags, ...rest) => {
    const file = await open(path, flags, ...rest);
    const close = file.close.bind(file);
    if (flags !== "wx") {
      if (copy && path !== target && ["sourceClose", "sourceBoth"].includes(fault)) {
        file.close = async () => {
          await close();
          counts.hits++;
          fail("EIO");
        };
      }
      return file;
    }
    counts.opened++;
    const active = copy === (path === target);
    file.close = async () => {
      await close();
      counts.closed++;
      if (active && ["close", "both", "cancelClose", "closeFull"].includes(fault)) {
        counts.hits++;
        if (fault === "cancelClose") return controller.abort();
        fail(fault === "closeFull" ? "ENOSPC" : "EIO");
      }
    };
    if (process.platform !== "win32") assert.equal((await file.stat()).mode & 0o777, 0o600);
    if (active && fault === "syncFull") file.sync = async () => {
      counts.hits++;
      fail("ENOSPC");
    };
    if (active && ["EINTR", "ENOSPC", "both", "abort", "sourceBoth"].includes(fault)) {
      const write = file.writeFile.bind(file);
      file.writeFile = async data => {
        const first = data[Symbol.asyncIterator] ? (await data.next()).value : data;
        await write(first.subarray(0, 7));
        assert.equal((await file.stat()).size, 7);
        counts.hits++;
        if (fault === "abort") {
          controller.abort();
          controller.signal.throwIfAborted();
        }
        fail(["both", "sourceBoth"].includes(fault) ? "ENOSPC" : fault);
      };
    }
    return file;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return counts;
}

for (const [ext, bytes] of Object.entries(inputs)) {
  for (const mode of ["new", "replace", "copy", "protected"]) {
    for (const fault of faults(ext, mode)) {
      test(`${ext} ${mode} ${fault}`, async t => {
        const dir = await fs.mkdtemp(join(tmpdir(), "writer-"));
        t.after(() => fs.rm(dir, { recursive: true, force: true }));
        const name = "out." + ext, target = join(dir, name);
        const prior = mode === "replace" || mode === "protected";
        const old = Buffer.from("previous");
        if (prior) await fs.writeFile(target, old, { mode: 0o600 });
        const original = prior && await fs.stat(target);
        const controller = new AbortController();
        const counts = inject(t, target, mode === "copy", fault, controller);
        const opts = { overwrite: mode === "replace", signal: controller.signal };
        const holder = {};
        const save = () => trackStages(holder, () => ext === "wav"
          ? writeMonoWav(target, blocks(fault), 4, 16000, opts)
          : writeOutputFile(target, bytes, opts));
        if (fault === "ok") {
          const receipt = await save();
          const actual = await fs.readFile(target);
          assert.deepEqual(actual, bytes);
          if (process.platform !== "win32") assert.equal((await fs.stat(target)).mode & 0o777, 0o600);
          if (ext === "wav") {
            assert.equal(receipt.bytes, actual.length);
            assert.equal(receipt.sha256, createHash("sha256").update(actual).digest("hex"));
          }
        } else {
          await assert.rejects(save, error => {
            const code = expected[fault] ?? fault;
            assert.equal(error.name === "AbortError" ? "abort" : error.code, code);
            if (code === "ENOSPC") assert.match(serializeError(error).error.hint, /Free up space/);
            return true;
          });
          assert.equal(holder.stage, "output");
          if (prior) {
            assert.deepEqual(await fs.readFile(target), old);
            assert.equal((await fs.stat(target)).ino, original.ino);
          }
        }
        assert.deepEqual(await fs.readdir(dir), prior || fault === "ok" ? [name] : []);
        assert.equal(counts.closed, counts.opened);
        const hits = { ok: 0, refuse: 0, throw: 0, short: 0, long: 0, both: 2, sourceBoth: 2 };
        assert.equal(counts.hits, hits[fault] ?? 1);
      });
    }
  }
}

test("cancelling a JSON save discards the partial file without reading the rest", async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), "writer-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const target = join(dir, "transcript.json"), old = '{"text":"First take."}\n';
  await fs.writeFile(target, old);
  const json = Buffer.from(JSON.stringify({ text: rows[0].text, segments: rows, durationSec: rows[0].end }) + "\n");
  const controller = new AbortController();
  let readTail = false;
  async function* chunks() {
    yield json.subarray(0, 7);
    controller.abort();
    yield json.subarray(7, 14);
    readTail = true;
    yield json.subarray(14);
  }
  await assert.rejects(writeOutputFile(target, chunks(), { overwrite: true, signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual(await fs.readdir(dir), ["transcript.json"]);
  assert.equal(await fs.readFile(target, "utf8"), old);
  assert.equal(readTail, false);
  await writeOutputFile(target, json, { overwrite: true });
  assert.deepEqual(await fs.readFile(target), json);
});
