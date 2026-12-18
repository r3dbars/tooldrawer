import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { packageVersion, requirePublishedPackage } from "../scripts/release.mjs";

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
