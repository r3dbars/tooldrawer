import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { packageVersion, packedFiles, publishRelease, requirePublishedPackage, requireSamePackage } from "../scripts/release.mjs";
import { qaRunHeaders } from "../scripts/loop/qa-run.mjs";
import { cloudflare } from "./helpers.mjs";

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
  assert.throws(() => requirePublishedPackage("tooldrawer@1.2.3", missing),
    /npm view tooldrawer@1\.2\.3 found E404\. .*Publish the package from packages\/tooldrawer first/);
  assert.throws(() => requirePublishedPackage("tooldrawer@1.2.3", () => ""), /found nothing/);
  assert.throws(() => requirePublishedPackage("tooldrawer@1.2.3", () => "1.2.2"), /found version 1\.2\.2/);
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
    fetch: async () => ({ ok: true, json: async () => ({ release }) }),
    git: (...args) => args[0] === "ls-remote" ? main + "\trefs/heads/main"
      : args[0] === "rev-parse" ? (args[1] === "HEAD" ? sha : remoteMain) : "",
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
  assert.deepEqual(requests, [[io.site + "/health", qaRunHeaders()]]);
  assert.deepEqual(steps, ["npm view", "wrangler deploy", "node tests/mcp-smoke.mjs", "git push", "git tag", "git push"]);
});

for (const [name, options] of [
  ["deploy", { fail: "wrangler deploy" }],
  ["health", { release: "c".repeat(40) }],
  ["smoke", { fail: "node tests/mcp-smoke.mjs" }],
]) test("a failed " + name + " leaves main and tags alone and names the rollback", async () => {
  const { steps, io } = fakeRelease(options);
  await assert.rejects(publishRelease(sha, tag, io),
    /Main and tags were not changed\..*\n  node_modules\/\.bin\/wrangler rollback 11111111-1111-4111-8111-111111111111 --message "Roll back ToolDrawer aaaaaaa"/s);
  if (name === "deploy") await assert.rejects(publishRelease(sha, tag, io), /Only if it shows ToolDrawer a{40} as current/);
  assert.ok(!steps.some(step => step.startsWith("git")), steps.join());
});

test("a tag that cannot be pushed says that the release is done, and its scores are kept", async () => {
  const { io } = fakeRelease(), run = io.run, recorded = [];
  io.run = (...args) => { run(...args); if (args[3]?.startsWith("refs/tags/")) throw Error("no network"); };
  io.recordPublished = commit => recorded.push(commit);
  await assert.rejects(publishRelease(sha, tag, io), /no network\nThe release itself is done.*\n  git push origin refs\/tags\/live-20260101-aaaaaaa/s);
  assert.deepEqual(recorded, [sha]);
});

test("a release stopped while it waits for the site names the rollback", async t => {
  const { steps, io } = fakeRelease({ release: "old" }), said = [];
  t.mock.method(console, "error", line => said.push(line));
  t.mock.method(process, "exit", code => { throw Error("exit " + code); });
  io.delay = async () => { process.emit("SIGINT", "SIGINT"); };
  await assert.rejects(publishRelease(sha, tag, io), /exit 1/);
  assert.match(said.join(), /Stopped by SIGINT\..*wrangler rollback 11111111-/s);
  assert.deepEqual(steps, ["npm view", "wrangler deploy"]);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.removeAllListeners(signal);
});

test("release deploys nothing when remote main moved since the check", async () => {
  const { steps, io } = fakeRelease();
  const git = io.git;
  io.git = (...args) => args[0] === "ls-remote" ? "d".repeat(40) + "\trefs/heads/main" : git(...args);
  await assert.rejects(publishRelease(sha, tag, io), /Remote main has moved.*Nothing was deployed/);
  assert.deepEqual(steps, ["npm view"]);
});
