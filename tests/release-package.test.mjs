import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { packageVersion, publishRelease, requirePublishedPackage } from "../scripts/release.mjs";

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
    run: (...args) => {
      const step = args.slice(0, 2).join(" ");
      steps.push(step);
      if (fail === step) throw Error("Command failed: " + step);
      if (args[1] === "push" && args[3] === sha + ":refs/heads/main") main = sha;
    },
  };
  return { steps, io };
}

test("release deploys and smoke checks before main moves, then tags", async () => {
  const { steps, io } = fakeRelease();
  await publishRelease(sha, tag, io);
  assert.deepEqual(steps, ["npm view", "wrangler deploy", "node tests/mcp-smoke.mjs", "git push", "git tag", "git push"]);
});

for (const [name, options] of [
  ["deploy", { fail: "wrangler deploy" }],
  ["health", { release: "c".repeat(40) }],
  ["smoke", { fail: "node tests/mcp-smoke.mjs" }],
]) test("a failed " + name + " leaves main and tags alone and names the rollback", async () => {
  const { steps, io } = fakeRelease(options);
  await assert.rejects(publishRelease(sha, tag, io),
    /Main and tags were not changed\..*\n  wrangler rollback --message "Roll back ToolDrawer aaaaaaa"/s);
  if (name === "deploy") await assert.rejects(publishRelease(sha, tag, io), /Only if it shows ToolDrawer a{40} as current/);
  assert.ok(!steps.some(step => step.startsWith("git")), steps.join());
});

test("release deploys nothing when remote main moved since the check", async () => {
  const { steps, io } = fakeRelease();
  const git = io.git;
  io.git = (...args) => args[0] === "ls-remote" ? "d".repeat(40) + "\trefs/heads/main" : git(...args);
  await assert.rejects(publishRelease(sha, tag, io), /Remote main has moved.*Nothing was deployed/);
  assert.deepEqual(steps, ["npm view"]);
});
