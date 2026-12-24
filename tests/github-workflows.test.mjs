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
  const guard = "github.repository == 'r3dbars/tooldrawer' && github.ref == 'refs/heads/main'";
  assert.ok(yml.includes("if: " + guard));
  assert.ok(yml.includes("if: inputs.publish && " + guard));
  assert.ok(yml.includes('test "$COMMIT" = "$GITHUB_SHA"'));
  assert.ok(yml.includes('repos/$GITHUB_REPOSITORY/commits/main'));
  assert.match(yml, /^ {4}environment: npm-publish$/m);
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
  assert.doesNotMatch(publish, /actions\/checkout|npm (ci|install)|secrets\./);
  assert.match(publish, /actions\/download-artifact@/);
  const send = publish.indexOf("npm publish ./tooldrawer.tgz --ignore-scripts");
  for (const check of ["openssl dgst -sha512", '"$EXPECTED"', "commits/main", "has($v)", "($v | parts) >"]) {
    assert.ok(publish.includes(check) && publish.indexOf(check) < send, check);
  }
  const confirm = publish.split("\n  confirm:\n")[1];
  assert.match(confirm, /needs: publish/);
  assert.match(confirm, /permissions: \{\}/);
  assert.doesNotMatch(confirm, /npm publish|id-token|uses:|secrets\./);
  assert.ok(publish.indexOf(".dist.integrity == $hash") > send);
  assert.ok(publish.indexOf('."dist-tags"[$tag] == $v') > send);
  assert.match(publish, /exit 1\s*$/);
});

test("workflows pin every action to a full commit SHA and keep checkout credentials off", async () => {
  for (const name of ["check.yml", "local-package.yml", "publish-npm.yml", "publish-mcp.yml"]) {
    const yml = await read(`workflows/${name}`);
    for (const [, ref] of yml.matchAll(/uses:\s*(\S+)/g)) {
      assert.match(ref, /@[0-9a-f]{40}$/, `${name}: ${ref}`);
    }
    const checkouts = [...yml.matchAll(/uses:\s*actions\/checkout@\S+\n([\s\S]*?)(?=\n\s*- |\n\s*[a-z_-]+:\n|$)/g)];
    for (const [, block] of checkouts) {
      assert.match(block, /persist-credentials:\s*false/, `${name}: actions/checkout must set persist-credentials: false`);
    }
    assert.doesNotMatch(
      yml,
      /Add-MpPreference|Set-MpPreference|DisableRealtimeMonitoring|ExclusionPath|Stop-Service[^\n]*WinDefend/i,
      `${name}: must not weaken Defender or runner security controls`,
    );
  }
});

test("local package workflow preserves full OS matrix, container check, cache safety and read-only permissions", async () => {
  const yml = await read("workflows/local-package.yml");
  assert.match(yml, /^permissions:\n {2}contents: read$/m);
  assert.match(yml, /^ {2}workflow_dispatch:/m);
  assert.match(yml, /^ {2}pull_request:/m);
  assert.match(yml, /^ {2}push:\n {4}branches: \[dev, main\]/m);
  for (const os of ["ubuntu-latest", "ubuntu-24.04-arm", "macos-latest", "windows-latest"]) {
    assert.ok(yml.includes(os), `missing matrix OS ${os}`);
  }
  assert.match(yml, /node: \["22", "24"\]/);
  assert.match(yml, /node: \$\{\{ needs\.engines\.outputs\.floor \}\}/);
  assert.match(yml, /node --test tests\/local-package\.test\.mjs/);
  assert.match(yml, /image: node:22-bookworm-slim/);
  assert.match(yml, /bash scripts\/container-npx-check\.sh/);
  assert.match(yml, /node scripts\/verify-local-package\.mjs/);
  // Never run two npm ci processes concurrently against the shared npm cache.
  assert.doesNotMatch(yml, /npm ci[^\n]*[^&]&[ \t]*$/m, "npm ci must not run concurrently against shared cache");
  // edit-video-runtime cache keys must include scripts/edit-video-runtime.mjs and package-lock.json.
  const keys = [...yml.matchAll(/key:\s*(edit-video-runtime-[^\n]+)/g)].map(m => m[1]);
  assert.ok(keys.length >= 2, "local-package.yml caches edit-video-runtime");
  for (const key of keys) {
    assert.ok(key.includes("'scripts/edit-video-runtime.mjs'"), key);
    assert.ok(key.includes("'package-lock.json'"), key);
  }
  // Cache saves stay push-only to avoid PR cache eviction.
  const saves = [...yml.matchAll(/if:\s*([^\n]+)\n\s+uses:\s*actions\/cache\/save@/g)].map(m => m[1]);
  assert.ok(saves.length >= 2, "local-package.yml separates cache restore and push-only save");
  for (const cond of saves) assert.match(cond, /github\.event_name == 'push'/, cond);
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
