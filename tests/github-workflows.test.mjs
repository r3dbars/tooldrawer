import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SHARED_FILES } from "../scripts/sync-cli-shared.mjs";

const read = name => readFile(new URL(`../.github/${name}`, import.meta.url), "utf8");

test("npm publish runs only from main or a cli-v tag on main, behind a protected environment", async () => {
  const yml = await read("workflows/publish-cli.yml");
  const jobIf = yml.match(/^ {4}if: (.+)$/m)?.[1] ?? "";
  assert.match(jobIf, /refs\/heads\/main/);
  assert.match(jobIf, /refs\/tags\/cli-v/);
  assert.doesNotMatch(jobIf, /refs\/heads\/dev/, "dev must not publish to npm");
  assert.match(yml, /^ {4}environment: npm-publish$/m);
  assert.match(yml, /fetch-depth: 0/);
  assert.match(yml, /git merge-base --is-ancestor "\$GITHUB_SHA" refs\/remotes\/origin\/main/);
  assert.match(yml, /npm test --prefix packages\/tooldrawer/);
  assert.ok(
    yml.indexOf("npm test --prefix packages/tooldrawer") < yml.indexOf("npm publish"),
    "the full package suite runs before publish",
  );
});

test("workflows pin every action to a full commit SHA", async () => {
  for (const name of ["local-package.yml", "publish-cli.yml", "publish-mcp.yml"]) {
    const yml = await read(`workflows/${name}`);
    for (const [, ref] of yml.matchAll(/uses:\s*(\S+)/g)) {
      assert.match(ref, /@[0-9a-f]{40}$/, `${name}: ${ref}`);
    }
  }
});

test("MCP registry publish sets its Node version", async () => {
  assert.match(await read("workflows/publish-mcp.yml"), /node-version: "\d+"/);
});

test("local package checks run when any source copied into the package changes", async () => {
  const yml = await read("workflows/local-package.yml");
  const blocks = [...yml.matchAll(/^ {4}paths:\n((?: {6}(?:- .+|#.*)\n)+)/gm)].map(m => m[1]);
  assert.equal(blocks.length, 2, "pull_request and push both filter by path");
  for (const block of blocks) {
    const paths = [...block.matchAll(/- "(.+)"/g)].map(m => m[1]);
    for (const [source] of SHARED_FILES) {
      const covered = paths.some(p => p === source || (p.endsWith("/**") && source.startsWith(p.slice(0, -2))));
      assert.ok(covered, `${source} missing from local-package.yml paths`);
    }
  }
});

test("dependabot watches both npm projects and the workflow actions", async () => {
  const yml = await read("dependabot.yml");
  assert.match(yml, /package-ecosystem: npm\n\s+directory: "\/"\n/);
  assert.match(yml, /package-ecosystem: npm\n\s+directory: "\/packages\/tooldrawer"\n/);
  assert.equal(yml.match(/target-branch: dev/g)?.length, 3, "update PRs target dev, not main");
  assert.match(yml, /package-ecosystem: github-actions/);
  assert.equal(yml.match(/interval: weekly/g)?.length, 3);
});

test("MCP publication requires the private live main, npm and a matching registry receipt", async () => {
  const yml = await read("workflows/publish-mcp.yml");
  assert.match(yml, /^on:\n  workflow_dispatch:\npermissions:\n  contents: read\n  id-token: write\njobs:/m);
  assert.equal(yml.match(/^ {4}if: (.+)$/m)?.[1],
    "github.ref == 'refs/heads/main' && github.repository == 'r3dbars/tooldrawer-dev'");
  const publish = yml.indexOf("./mcp-publisher publish --skip-existing");
  for (const gate of ['.release == $sha', '$GITHUB_SHA', '/mcp/server-card', '.packages == $expected[0].packages',
    '.remotes == $expected[0].remotes', 'npm view "tooldrawer@$version" mcpName', 'sha256sum --check',
    './mcp-publisher validate', './mcp-publisher login github-oidc']) {
    const index = yml.indexOf(gate);
    assert.ok(index >= 0 && index < publish, gate);
  }
  assert.ok(yml.indexOf("/versions/latest") > publish);
  assert.ok(yml.lastIndexOf(".version == $expected[0].version") > publish);
});

test("only the private repository uses Justin's Mac, and never for Dependabot", async () => {
  for (const name of ["check.yml", "local-package.yml"]) {
    const yml = await read(`workflows/${name}`);
    const lines = yml.split("\n").filter(line => line.includes("tooldrawer-mac"));
    assert.equal(lines.length, 1, `${name} has one Mac job`);
    assert.match(lines[0], /pull_request\.user\.login != 'dependabot\[bot\]' && 'tooldrawer-mac' \|\| 'ubuntu-latest'/, name);
    // The repository guard sits on runs-on or on the job's own `if`.
    const job = yml.slice(0, yml.indexOf(lines[0]) + lines[0].length).split(/^ {2}[\w-]+:$/m).at(-1);
    assert.match(job, /github\.repository == 'r3dbars\/tooldrawer-dev' &&/, name);
  }
});

test("the full set of systems runs in the private repository only by hand", async () => {
  const jobs = (await read("workflows/local-package.yml")).split(/^jobs:$/m)[1].split(/^ {2}(?=[\w-]+:$)/m).slice(1);
  for (const id of ["engines", "verify", "container"]) {
    const job = jobs.find(j => j.startsWith(id + ":"));
    assert.match(job, /^ {4}if: github\.repository != 'r3dbars\/tooldrawer-dev' \|\| github\.event_name == 'workflow_dispatch'$/m, id);
  }
});
