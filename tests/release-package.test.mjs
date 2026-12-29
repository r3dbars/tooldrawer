import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageVersion, packedFiles, publishRelease, requirePublishedPackage, requireSamePackage } from "../scripts/release.mjs";
import { qaRunHeaders } from "../scripts/loop/qa-run.mjs";
import { cloudflare, tagReceipt } from "./helpers.mjs";

const files = (pkg, server, listed = server) => path => JSON.stringify(path === "server.json"
  ? { version: server, packages: [{ registryType: "npm", identifier: "tooldrawer", version: listed }] }
  : { name: "tooldrawer", version: pkg });

test("release reads the npm version from the package the site advertises", () => {
  const pkg = JSON.parse(readFileSync(new URL("../packages/tooldrawer/package.json", import.meta.url), "utf8"));
  assert.equal(packageVersion(), "tooldrawer@" + pkg.version);
  assert.equal(packageVersion(files("1.2.3", "1.2.3")), "tooldrawer@1.2.3");
});

test("release stops when server.json and the package disagree", () => {
  assert.throws(() => packageVersion(files("1.2.4", "1.2.3")), /different versions \(1\.2\.3 and 1\.2\.4\)/);
  assert.throws(() => packageVersion(files("1.2.3", "1.2.3", "1.2.2")), /different versions/);
});

test("release stops until npm has the advertised version", () => {
  const asked = [];
  requirePublishedPackage("tooldrawer@1.2.3", spec => (asked.push(spec), "1.2.3\n"));
  assert.deepEqual(asked, ["tooldrawer@1.2.3"]);
  const missing = () => { throw Object.assign(Error("Command failed"), { stderr: "npm error code E404\nnpm error 404 No match found for version 1.2.3" }); };
  assert.throws(() => requirePublishedPackage("tooldrawer@1.2.3", missing), /found E404.*release-recovery/);
  for (const code of ["ETIMEDOUT", "ENOTFOUND", "E403"]) {
    assert.throws(() => requirePublishedPackage("tooldrawer@1.2.3", () => { throw Error(code); }), error => {
      assert.ok(error.message.includes(code));
      assert.match(error.message, /release-recovery/);
      assert.doesNotMatch(error.message, /publish the package|release again/i);
      return true;
    });
  }
  assert.throws(() => requirePublishedPackage("tooldrawer@1.2.3", () => ""), /found nothing/);
  assert.throws(() => requirePublishedPackage("tooldrawer@1.2.3", () => "1.2.2"), /found version 1\.2\.2/);
  assert.throws(() => requirePublishedPackage("tooldrawer@1.2.3", () => "private-marker\nPublish again"), error => {
    assert.match(error.message, /invalid response.*release-recovery/);
    assert.doesNotMatch(error.message, /private-marker|Publish again/);
    return true;
  });
});

const PUBLISHED = { "package.json": "1", "src/cli.mjs": "2", "src/redact.mjs": "3" };
const LOCAL = { "package.json": "1", "src/cli.mjs": "changed", "src/install.mjs": "4" };
const packs = (published, local) => spec => new Map(Object.entries(spec === "tooldrawer@1.2.3" ? published : local));

test("release stops when npm has the same version with different files", () => {
  assert.deepEqual(requireSamePackage("tooldrawer@1.2.3", { files: packs(PUBLISHED, PUBLISHED) }), []);
  assert.throws(() => requireSamePackage("tooldrawer@1.2.3", { files: packs(PUBLISHED, LOCAL) }),
    /differs from packages\/tooldrawer in 3 files:\n  src\/cli\.mjs\n  src\/install\.mjs\n  src\/redact\.mjs\n.*--allow-package-drift/s);
});

test("the owner can accept a package difference, and the release tag keeps the reason", async () => {
  const logged = [];
  const changed = requireSamePackage("tooldrawer@1.2.3", { allow: "readme only", files: packs(PUBLISHED, LOCAL), log: line => logged.push(line) });
  assert.equal(changed.length, 3);
  assert.match(logged.join("\n"), /src\/cli\.mjs[^]*Allowed by --allow-package-drift: readme only/);
  const { io } = fakeRelease();
  const run = io.run;
  let message;
  io.run = (...args) => { if (args[1] === "tag") message = args.at(-1); return run(...args); };
  await publishRelease(sha, tag, { ...io, allowDrift: "readme only" });
  assert.match(message, /npm package differs from this commit, allowed by the owner: readme only/);
});

test("the comparison hashes what npm would pack", () => {
  const files = packedFiles(fileURLToPath(new URL("../packages/tooldrawer", import.meta.url)));
  const raw = readFileSync(new URL("../packages/tooldrawer/src/cli.mjs", import.meta.url));
  assert.equal(files.get("src/cli.mjs"), createHash("sha256").update(raw).digest("hex"));
  assert.ok(files.has("package.json") && files.has("README.md"));
  assert.ok(![...files.keys()].some(file => file.startsWith("test/")));
});

const previous = "11111111-1111-4111-8111-111111111111";
const sha = "a".repeat(40), tag = "live-20260101-aaaaaaa";
function fakeRelease({ fail, release = sha, remoteMain = "b".repeat(40) } = {}) {
  const steps = [];
  let main = remoteMain;
  const io = {
    site: "https://example.com", wrangler: "wrangler", log() {}, published: () => steps.push("npm view"),
    delay: async () => {}, recordPublished() {},
    fetch: async () => Response.json({ ok: true, release }),
    git: (...args) => tagReceipt(args[0], args[1], args[2], sha) || (args[0] === "remote" ? "https://github.com/r3dbars/tooldrawer-dev.git" : args[0] === "ls-remote" ? main + "\trefs/heads/main"
      : args[0] === "rev-parse" ? (args[1] === "HEAD" ? sha : remoteMain) : ""),
    read: cloudflare([{ id: previous }]),
    run: (...args) => {
      const step = args.slice(0, 2).join(" ");
      steps.push(step);
      if (step === "wrangler deploy") assert.equal(process.env.TOOLDRAWER_DEPLOY, "release", "the deploy guard would refuse this");
      if (fail === step) throw Error("Command failed: " + step);
      if (args[1] === "push" && args[3] === sha + ":refs/heads/main") main = sha;
    },
  };
  return { steps, io };
}

test("release deploys and smoke checks before main moves, then tags", async () => {
  const { steps, io } = fakeRelease();
  const requests = [], health = io.fetch;
  io.fetch = (url, options) => { requests.push([url, options.headers]); return health(); };
  await publishRelease(sha, tag, io);
  assert.deepEqual(requests, Array(2).fill([io.site + "/health", qaRunHeaders()]));
  assert.deepEqual(steps, ["npm view", "wrangler deploy", "node tests/mcp-smoke.mjs", "git push", "git tag", "git push"]);
});

for (const [name, options] of [
  ["deploy", { fail: "wrangler deploy" }],
  ["health", { release: "c".repeat(40) }],
  ["smoke", { fail: "node tests/mcp-smoke.mjs" }],
]) test("a failed " + name + " leaves main and tags alone and directs recovery", async () => {
  const { steps, io } = fakeRelease(options);
  await assert.rejects(publishRelease(sha, tag, io), /Current traffic is unconfirmed.*release-recovery/);
  assert.ok(!steps.some(step => step.startsWith("git")), steps.join());
});

test("a missing tag leaves a deployment record without retry instructions", async () => {
  const { io } = fakeRelease(), run = io.run, recorded = [];
  io.recordPublished = commit => recorded.push(commit);
  const git = io.git;
  io.git = (...args) => args[0] === "ls-remote" && args[2].startsWith("refs/tags/") ? sha + "\trefs/heads/main" : git(...args);
  io.run = (...args) => { run(...args); if (args.at(-1).startsWith("refs/tags/")) throw Error("no network"); };
  await assert.rejects(publishRelease(sha, tag, io), /Remote tag is missing/);
  assert.deepEqual(recorded, [sha]);
});

test("a release stopped while it waits for the site reports uncertainty and removes only its own handlers", async t => {
  const { steps, io } = fakeRelease({ release: "old" }), said = [];
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const listeners = signals.map(signal => process.listeners(signal));
  t.mock.method(console, "error", line => said.push(line));
  const exit = t.mock.method(process, "exit", code => { throw Error("exit " + code); });
  io.delay = async () => { process.listeners("SIGINT").find(fn => !listeners[0].includes(fn))?.("SIGINT"); };
  await assert.rejects(publishRelease(sha, tag, io), /release-recovery/);
  assert.deepEqual(exit.mock.calls.map(call => call.arguments), [[1]]);
  assert.match(said.join(), /Stopped by SIGINT\..*Last health SHA: unknown.*release-recovery/s);
  assert.doesNotMatch(said.join(), /wrangler rollback|Production now serves/);
  assert.deepEqual(steps, ["npm view", "wrangler deploy"]);
  assert.deepEqual(signals.map(signal => process.listeners(signal)), listeners);
});

test("interruption during the final health read cannot leave a release record or change Git", async t => {
  const { steps, io } = fakeRelease(), said = [], records = [];
  const initial = process.listeners("SIGTERM");
  const exit = t.mock.method(process, "exit", () => { throw Error("interrupted"); });
  t.mock.method(console, "error", line => said.push(line));
  const get = io.fetch;
  io.fetch = async () => {
    if (steps.includes("node tests/mcp-smoke.mjs")) process.listeners("SIGTERM").find(fn => !initial.includes(fn))?.("SIGTERM");
    return get();
  };
  io.recordPublished = id => records.push(id);
  await assert.rejects(publishRelease(sha, tag, io), /release-recovery/);
  assert.deepEqual(exit.mock.calls.map(call => call.arguments), [[1]]);
  assert.match(said.join(), /Stopped by SIGTERM\..*Current traffic is unconfirmed.*release-recovery/s);
  assert.ok(said.join().includes("Last health SHA: " + sha));
  assert.deepEqual(steps, ["npm view", "wrangler deploy", "node tests/mcp-smoke.mjs"]);
  assert.deepEqual(records, []);
  assert.deepEqual(process.listeners("SIGTERM"), initial);
});

test("release deploys nothing when remote main moved since the check", async () => {
  const { steps, io } = fakeRelease();
  const git = io.git;
  io.git = (...args) => args[0] === "ls-remote" ? "d".repeat(40) + "\trefs/heads/main" : git(...args);
  await assert.rejects(publishRelease(sha, tag, io), /Remote main has moved.*Nothing was deployed/);
  assert.deepEqual(steps, ["npm view"]);
});

test("an offline archive with the same version must match the reviewed bytes", t => {
  const dir = mkdtempSync(join(tmpdir(), "release-archive-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "example-tool", version: "1.0.0" }));
  writeFileSync(join(dir, "index.js"), "export default 1;");
  const [review] = JSON.parse(execFileSync("npm", ["pack", "--offline", "--json", "--dry-run"], { cwd: dir }));
  assert.ok(packedFiles(dir, review.integrity).has("index.js"));
  writeFileSync(join(dir, "index.js"), "export default 2;");
  assert.throws(() => packedFiles(dir, review.integrity), /differs from the reviewed SHA-512/);
});
