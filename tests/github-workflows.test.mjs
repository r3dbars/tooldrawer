import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SHARED_FILES } from "../scripts/sync-cli-shared.mjs";

const read = name => readFile(new URL(`../.github/${name}`, import.meta.url), "utf8");

test("npm publication requires a manual request for the exact public main commit", async () => {
  const yml = await read("workflows/publish-npm.yml");
  assert.match(yml, /^  workflow_dispatch:/m);
  assert.doesNotMatch(yml, /^  (push|pull_request|workflow_run|schedule):/m);
  assert.match(yml, /publish:\n +description: [^\n]+\n +type: boolean\n +default: false/);
  assert.match(yml, /override_check:\n +description: [^\n]+\n +type: boolean\n +default: false/);
  assert.match(yml, /override_reason:\n +description: [^\n]+\n +type: string/);
  const guard = "github.repository == 'r3dbars/tooldrawer' && github.ref == 'refs/heads/main'";
  assert.ok(yml.includes("if: " + guard));
  assert.ok(yml.includes("if: inputs.publish && " + guard));
  assert.ok(yml.includes('test "$COMMIT" = "$GITHUB_SHA"'));
  assert.ok(yml.includes('repos/$GITHUB_REPOSITORY/commits/main'));
  assert.match(yml, /^ {4}environment: npm-publish$/m);
  assert.match(yml, /^permissions:\n {2}contents: read\n {2}actions: read$/m);
});

test("only the isolated publish job gets an identity, and it must use the checked tarball", async () => {
  const yml = await read("workflows/publish-npm.yml");
  const [verify, publish] = yml.split("\n  publish:\n");
  assert.doesNotMatch(verify, /id-token: write/);
  assert.match(verify, /npm test --prefix packages\/tooldrawer/);
  assert.match(verify, /npm pack --json/);
  assert.match(verify, /npm publish .*--dry-run/);
  assert.match(verify, /actions\/upload-artifact@/);
  assert.match(publish, /needs: verify/);
  assert.match(publish, /id-token: write/);
  assert.match(publish, /actions: read/);
  assert.doesNotMatch(publish, /actions\/checkout|npm (ci|install)|secrets\./);
  assert.match(publish, /actions\/download-artifact@/);
  const send = publish.indexOf("npm publish ./tooldrawer.tgz --ignore-scripts");
  for (const check of ["openssl dgst -sha512", '"$EXPECTED"', "commits/main", "has($v)", "($v | parts) >",
    "actions/workflows/check.yml/runs?head_sha=", '"$status" == completed && "$conclusion" == success',
    "override_check requires a written reason"]) {
    assert.ok(publish.includes(check) && publish.indexOf(check) < send, check);
  }
  // Verify refuses a red or missing Check run before packing; publish rechecks before npm.
  assert.match(verify, /actions\/workflows\/check\.yml\/runs\?head_sha=/);
  assert.match(verify, /override_check requires a written reason/);
  const confirm = publish.split("\n  confirm:\n")[1];
  assert.match(confirm, /needs: publish/);
  assert.match(confirm, /permissions: \{\}/);
  assert.doesNotMatch(confirm, /npm publish|id-token|uses:|secrets\./);
  assert.ok(publish.indexOf(".dist.integrity == $hash") > send);
  assert.ok(publish.indexOf('."dist-tags"[$tag] == $v') > send);
  assert.match(publish, /exit 1\s*$/);
});

test("workflows pin every action to a full commit SHA", async () => {
  for (const name of ["local-package.yml", "publish-npm.yml", "publish-mcp.yml"]) {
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
  assert.ok(yml.includes('qa_run=$(node scripts/loop/qa-run.mjs)'));
  assert.ok(yml.includes('audit=(-H "X-ToolDrawer-Probe: audit" -H "X-ToolDrawer-QA-Run: $qa_run")'));
  const probes = yml.split("\n").filter(line => line.includes("https://tooldrawer.app/"));
  assert.equal(probes.length, 2);
  for (const probe of probes) assert.ok(probe.includes('curl -fsS "${audit[@]}"'), probe);
  for (const gate of ['.release == $sha', '$GITHUB_SHA', '/mcp/server-card', '.packages == $expected[0].packages',
    '.remotes == $expected[0].remotes', 'npm view "tooldrawer@$version" mcpName', 'sha256sum --check',
    './mcp-publisher validate', './mcp-publisher login github-oidc']) {
    const index = yml.indexOf(gate);
    assert.ok(index >= 0 && index < publish, gate);
  }
  assert.ok(yml.indexOf("/versions/latest") > publish);
  assert.ok(yml.lastIndexOf(".version == $expected[0].version") > publish);
});
