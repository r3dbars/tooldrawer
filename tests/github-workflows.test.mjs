import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("the npm workflow accepts version 0.12.0 and nothing else", async () => {
  const npm = await read("workflows/publish-npm.yml");
  const steps = npm.split("\n    steps:\n")[1];
  const script = steps.match(/^ {8}run: \|\n((?: {10}.*\n)+)/m)[1].replace(/^ {10}/gm, "");
  const guard = script.match(/^test "\$VERSION"[\s\S]*?^\}$/m)[0];
  assert.ok(script.indexOf(guard) < script.indexOf("gh api"), "refuse before doing anything else");
  // Rehearsals and publications share this first step, and nothing before the guard lets a rehearsal past it.
  assert.equal(script.slice(0, script.indexOf(guard)).trim(), "set -eu");
  assert.doesNotMatch(guard, /PUBLISH/);
  assert.doesNotMatch(steps.slice(0, steps.indexOf("run: |")), /^ +if:/m);
  assert.match(npm.split("\n  publish:\n")[1], /^ {4}needs: verify$/m);
  const status = VERSION => spawnSync("bash", ["-c", guard], { env: { PATH: process.env.PATH, VERSION } }).status;
  assert.equal(status("0.12.0"), 0);
  for (const version of ["", "0.11.1", "0.12.1", "0.12.0-beta.1", "00.12.0", "1.12.0"]) assert.equal(status(version), 1, version);
  // The website stops on its own switch. The registry workflow skips its job in this repository.
  assert.match(await readFile(new URL("../scripts/release.mjs", import.meta.url), "utf8"), /^const PUBLIC_RELEASE_HOLD = true;$/m);
  assert.doesNotMatch(await read("workflows/publish-mcp.yml"), /'r3dbars\/tooldrawer'/);
});

const REVIEWED = "sha512-yPFQUtk4JiTuKi3M+m7SItTl+XMl+bftsrd8i1MPHGOZxLfy2x3ghsGUv4WdtJ4LUw++tEUpSICDb+7snrttUw=="; // the tooldrawer 0.12.0 archive
const stepScript = (yml, name) => yml.split(`\n      - name: ${name}\n`)[1].match(/^ {8}run: \|\n((?: {10}.*\n|\n)+)/m)[1].replace(/^ {10}/gm, "");

test("the npm workflow refuses any tag or integrity but the reviewed pair before doing anything else", async () => {
  const yml = await read("workflows/publish-npm.yml");
  assert.equal(yml.match(/^  APPROVED_INTEGRITY: (.+)$/m)[1], REVIEWED);
  assert.equal(yml.split("sha512-yPFQUt").length, 2, "pinned in one place");
  assert.equal(yml.match(/^ {8}options: (.+)$/m)[1], "[latest]");
  const script = stepScript(yml, "Check the requested release");
  const guards = script.slice(0, script.indexOf("gh api"));
  assert.doesNotMatch(guards, /PUBLISH|curl|npm |node /); // a rehearsal gets no exception, and nothing runs first
  const run = (values = {}) => spawnSync("bash", ["-c", guards], { env: { PATH: process.env.PATH, VERSION: "0.12.0", DIST_TAG: "latest",
    EXPECTED: REVIEWED, APPROVED_INTEGRITY: REVIEWED, COMMIT: "a".repeat(40), GITHUB_SHA: "a".repeat(40), ...values } }).status;
  assert.equal(run(), 0);
  for (const DIST_TAG of ["", "beta", "next", "Latest", "latest "]) assert.equal(run({ DIST_TAG }), 1, DIST_TAG);
  for (const EXPECTED of ["", "sha512-", `sha512-${"A".repeat(86)}==`, REVIEWED.slice(0, -1), REVIEWED + " ", REVIEWED.toLowerCase()]) {
    assert.equal(run({ EXPECTED }), 1, EXPECTED);
  }
  for (const VERSION of ["0.11.1", "0.12.1"]) assert.equal(run({ VERSION }), 1, VERSION);
  assert.equal(run({ COMMIT: "b".repeat(40) }), 1);
});

test("packed and downloaded bytes must match the pin, whatever integrity was typed", async t => {
  const yml = await read("workflows/publish-npm.yml");
  const root = await mkdtemp(join(tmpdir(), "npm-pin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "tooldrawer.tgz");
  await writeFile(file, "synthetic archive");
  const own = "sha512-" + createHash("sha512").update("synthetic archive").digest("base64");
  const packed = stepScript(yml, "Pack once and check the reviewed bytes");
  const recheck = stepScript(yml, "Recheck the archive, public main and registry");
  const checks = {
    rehearsal: "set -eu\n" + packed.slice(packed.indexOf("actual="), packed.indexOf("npm publish")),
    publish: recheck.slice(0, recheck.indexOf("tar -xOf")),
  };
  for (const [name, script] of Object.entries(checks)) {
    const run = (values = {}) => spawnSync("bash", ["-c", script], { cwd: root, env: { PATH: process.env.PATH, RUNNER_TEMP: root,
      VERSION: "0.12.0", DIST_TAG: "latest", EXPECTED: own, APPROVED_INTEGRITY: own, ...values } }).status;
    assert.equal(run(), 0, name);
    // The typed value matches these bytes, but the pin does not.
    assert.equal(run({ APPROVED_INTEGRITY: REVIEWED }), 1, name);
    assert.equal(run({ APPROVED_INTEGRITY: "" }), 1, name);
    assert.doesNotMatch(script, /EXPECTED/, name);
    if (name === "publish") {
      assert.equal(run({ DIST_TAG: "beta" }), 1);
      assert.equal(run({ VERSION: "0.12.1" }), 1);
    }
  }
  // Nothing is sent, or handed to the publish job, before its check. The tag is fixed.
  assert.ok(yml.indexOf('test "$actual" = "$APPROVED_INTEGRITY"') < yml.indexOf("actions/upload-artifact@"));
  assert.deepEqual([...yml.matchAll(/npm publish [^\n]*--tag (\S+)/g)].map(m => m[1]), ["latest", "latest"]);
  assert.doesNotMatch(yml, /APPROVED_INTEGRITY=|GITHUB_ENV/);
});

test("only the isolated publish job gets an identity, and it must use the checked tarball", async () => {
  const yml = await read("workflows/publish-npm.yml");
  const [verify, publish] = yml.split("\n  publish:\n");
  assert.match(verify, /^permissions:\n  contents: read\n  actions: read # [^\n]+\n+\S/m);
  assert.doesNotMatch(verify, /^ +permissions:|id-token: write/m);
  assert.match(verify, /npm test --prefix packages\/tooldrawer/);
  assert.match(verify, /npm pack --json/);
  assert.match(verify, /npm publish .*--dry-run/);
  assert.match(publish, /needs: verify/);
  assert.match(publish, /^    permissions:\n      contents: read\n      actions: read\n      id-token: write\n+    \S/m);
  assert.doesNotMatch(publish, /actions\/checkout|npm (ci|install)|secrets\./);
  const send = publish.indexOf("npm publish ./tooldrawer.tgz --ignore-scripts");
  for (const check of ["openssl dgst -sha512", '"$APPROVED_INTEGRITY"', "commits/main", "has($v)", "($v | parts) >"]) {
    assert.ok(publish.includes(check) && publish.indexOf(check) < send, check);
  }
  const confirm = publish.split("\n  confirm:\n")[1];
  assert.match(confirm, /needs: publish/);
  assert.match(confirm, /permissions: \{\}/);
  assert.doesNotMatch(confirm, /npm publish|id-token|uses:|secrets\./);
  assert.ok(publish.indexOf(".dist.integrity == $hash") > send);
  assert.ok(confirm.includes('--arg hash "$APPROVED_INTEGRITY"'));
  assert.ok(publish.indexOf('."dist-tags".latest == $v') > send);
  assert.match(publish, /exit 1\s*$/);
});

test("npm publication needs a green Check for this commit's push to main, with no override", async () => {
  const yml = await read("workflows/publish-npm.yml");
  const [verify, publish] = yml.split("\n  publish:\n");
  const filter = yml.match(/^  CHECK_IS_GREEN: >-\n((?: {4}.+\n)+)/m)?.[1].replace(/\s+/g, " ").trim();
  assert.equal(filter, '[.workflow_runs[] | select(.head_sha == $sha and .head_branch == "main" and ' +
    '.event == "push" and .head_repository.full_name == $repo)] | max_by(.run_number) | ' +
    '.status == "completed" and .conclusion == "success"');
  const query = 'gh api "repos/$GITHUB_REPOSITORY/actions/workflows/check.yml/runs?head_sha=$GITHUB_SHA&branch=main&event=push&per_page=100" > check-runs.json';
  const gate = /jq -e --arg sha "\$GITHUB_SHA" --arg repo "\$GITHUB_REPOSITORY" "\$CHECK_IS_GREEN" check-runs\.json \|\| \{\n +echo "::error::[^\n]+\n +exit 1\n +\}/;
  // Before the commit's code runs, and again just before npm.
  for (const [job, next] of [[verify, "actions/checkout@"], [publish, "npm publish ./tooldrawer.tgz"]]) {
    const at = job.search(gate);
    assert.ok(job.includes(query) && job.indexOf(query) < at && at < job.indexOf(next), next);
  }
  const inputs = yml.match(/^    inputs:\n([\s\S]*?)^permissions:/m)[1];
  assert.deepEqual([...inputs.matchAll(/^ {6}([\w-]+):$/gm)].map(m => m[1]), ["commit", "version", "tag", "integrity", "publish"]);
  assert.doesNotMatch(yml, /inputs\.override|continue-on-error/i);
});

test("npm hands one verified tarball to the publish workspace in the same run", async () => {
  const yml = await read("workflows/publish-npm.yml");
  const [verify, publish] = yml.split("\n  confirm:\n")[0].split("\n  publish:\n");
  function artifactInputs(job, action) {
    const steps = job.split("\n      - ").filter(step => step.startsWith(`uses: actions/${action}@`));
    assert.equal(steps.length, 1, action);
    assert.match(steps[0], /^        with:$/m);
    return steps[0].split("\n").filter(line => /^          [\w-]+:/.test(line)).map(line => line.trim()).sort();
  }
  // Direct uploads ignore the artifact name. Keep ZIP defaults and download
  // by name into the workspace without a token or a different run ID.
  assert.ok(verify.includes('mv "$archive" "$RUNNER_TEMP/tooldrawer.tgz"'));
  assert.deepEqual(artifactInputs(verify, "upload-artifact"), [
    "if-no-files-found: error",
    "name: verified-cli",
    "path: ${{ runner.temp }}/tooldrawer.tgz",
    "retention-days: 1",
  ]);
  assert.deepEqual(artifactInputs(publish, "download-artifact"), ["name: verified-cli"]);
  assert.ok(publish.includes("openssl dgst -sha512 -binary tooldrawer.tgz"));
});

function assertCheckoutCredentialsOff(name, yml) {
  const total = [...yml.matchAll(/uses:\s*actions\/checkout@/g)].length;
  const checkouts = [...yml.matchAll(/uses:\s*actions\/checkout@[^\n]*\n([\s\S]*?)(?=\n {6}- |\n {2}[\w-]+:\n|(?![\s\S]))/g)];
  assert.equal(checkouts.length, total, `${name}: parsed every actions/checkout step`);
  for (const [, block] of checkouts) {
    assert.match(block, /^\s+persist-credentials:\s*false(?:\s*#.*)?$/m, `${name}: actions/checkout must set persist-credentials: false`);
  }
}

function assertPushOnlyCacheSaves(name, yml, expectedMin) {
  assert.doesNotMatch(yml, /uses:\s*actions\/cache@/, `${name}: use actions/cache/restore + conditional actions/cache/save instead of combined actions/cache`);
  const totalSaves = [...yml.matchAll(/uses:\s*actions\/cache\/save@/g)].length;
  assert.ok(totalSaves >= expectedMin, `${name}: expected at least ${expectedMin} actions/cache/save step(s), found ${totalSaves}`);
  const guarded = [...yml.matchAll(/^\s+if:\s*([^\n]+)\n\s+uses:\s*actions\/cache\/save@/gm)].map(m => m[1].trim());
  assert.equal(guarded.length, totalSaves, `${name}: every actions/cache/save must have an immediately preceding if:`);
  for (const cond of guarded) {
    assert.match(cond, /^github\.event_name == 'push'(?: && [^|]+)?$/, `${name}: cache save must be strictly push-only: ${cond}`);
  }
}

test("workflows pin every action to a full commit SHA and keep checkout credentials off", async () => {
  for (const name of ["check.yml", "local-package.yml", "publish-npm.yml", "publish-mcp.yml"]) {
    const yml = await read(`workflows/${name}`);
    for (const [, ref] of yml.matchAll(/uses:\s*(\S+)/g)) {
      assert.match(ref, /@[0-9a-f]{40}$/, `${name}: ${ref}`);
    }
    assertCheckoutCredentialsOff(name, yml);
    assert.doesNotMatch(
      yml,
      /Add-MpPreference|Set-MpPreference|DisableRealtimeMonitoring|ExclusionPath|Stop-Service[^\n]*WinDefend/i,
      `${name}: must not weaken Defender or runner security controls`,
    );
  }
  // Prove mutating persist-credentials in check.yml/local-package.yml (with inline `# v...` tags) fails.
  const checkYml = await read("workflows/check.yml");
  assert.throws(() => assertCheckoutCredentialsOff("check.yml", checkYml.replace("persist-credentials: false", "persist-credentials: true")));
});

test("local package workflow preserves full OS matrix, container check, cache safety and read-only permissions", async () => {
  const yml = await read("workflows/local-package.yml");
  assert.match(yml, /^permissions:\n {2}contents: read$/m);
  assert.match(yml, /^ {2}workflow_dispatch:/m);
  assert.match(yml, /^ {2}pull_request:/m);
  assert.match(yml, /^ {2}push:\n {4}branches: \[dev, main\]/m);
  assert.match(yml, /^concurrency:\n {2}group: local-package-\$\{\{ github\.event_name \}\}-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: true$/m);
  assert.match(yml, /^ {8}os: \[ubuntu-latest, ubuntu-24\.04-arm, macos-latest, windows-latest, windows-11-arm\]$/m);
  assert.match(yml, /^ {8}node: \["22", "24"\]$/m);
  assert.match(yml, /node: \$\{\{ needs\.engines\.outputs\.floor \}\}/);

  const jobsSection = yml.split(/^jobs:\n/m)[1] ?? "";
  for (const jobName of ["engines", "verify", "container"]) {
    const match = jobsSection.match(new RegExp(`^ {2}${jobName}:\\n([\\s\\S]*?)(?=^ {2}[\\w-]+:\\n|(?![\\s\\S]))`, "m"));
    assert.ok(match, `missing ${jobName} job`);
    const body = match[1];
    assert.doesNotMatch(body, /^ {4}if:/m, `${jobName} must always run`);
    assert.doesNotMatch(body, /^\s+exclude:/m, `${jobName} matrix must not exclude platforms`);
    assert.doesNotMatch(body, /^\s+continue-on-error:/m, `${jobName} must not swallow failures`);
  }

  assert.match(yml, /node --test tests\/local-package\.test\.mjs/);
  const container = yml.split(/^  container:$/m)[1];
  assert.match(container, /image: node:22-bookworm-slim/);
  assert.match(container, /^    defaults:\n      run:\n        shell: bash$/m);
  assert.match(yml, /bash scripts\/container-npx-check\.sh/);
  assert.match(yml, /node scripts\/verify-local-package\.mjs/);
  assert.match(yml, /--npm-cache/, "verify-local-package must receive an isolated empty --npm-cache");
  // Never run two npm ci processes concurrently against the shared npm cache.
  assert.doesNotMatch(yml, /npm ci[^\n]*(?<!&)&\s*$/m, "npm ci must not run concurrently against shared cache");
  // edit-video-runtime cache keys must include scripts/edit-video-runtime.mjs, package-lock.json, and OS/container isolation.
  const keys = [...yml.matchAll(/key:\s*(edit-video-runtime-[^\n]+)/g)].map(m => m[1]);
  assert.equal(keys.length, 2, "local-package.yml caches edit-video-runtime in verify and container");
  for (const key of keys) {
    assert.ok(key.includes("'scripts/edit-video-runtime.mjs'"), key);
    assert.ok(key.includes("'package-lock.json'"), key);
  }
  assert.ok(keys.some(k => k.includes("${{ runner.os }}")), "verify edit-video-runtime key must include runner.os");
  assert.ok(keys.some(k => k.includes("-container-")), "container edit-video-runtime key must stay isolated from host zstd cache");
  // Cache saves stay strictly push-only to avoid PR cache eviction.
  assertPushOnlyCacheSaves("local-package.yml", yml, 2);
});

test("MCP registry publish sets its Node version", async () => {
  assert.match(await read("workflows/publish-mcp.yml"), /node-version: "\d+"/);
});

test("successful package jobs require both the verifier report and container summary", async () => {
  const yml = await read("workflows/local-package.yml");
  for (const section of ["Upload report", "Upload summary"]) {
    const upload = yml.split("      - name: " + section + "\n")[1].split("\n\n")[0];
    assert.match(upload, /^          if-no-files-found: error$/m);
  }
});

test("local package checks cover bundled inputs, verifier dependencies and shared sources", async () => {
  const yml = await read("workflows/local-package.yml");
  const blocks = [...yml.matchAll(/^ {4}paths:\n((?: {6}(?:- .+|#.*)\n)+)/gm)].map(m => m[1]);
  assert.equal(blocks.length, 2, "pull_request and push both filter by path");
  for (const block of blocks) {
    const paths = [...block.matchAll(/- "(.+)"/g)].map(m => m[1]);
    for (const source of [
      ...SHARED_FILES.map(([file]) => file),
      "scripts/reframe-native-entry.mjs", "public/fonts/inter.woff2", "public/fonts/Inter-OFL.txt",
      "public/examples/speech/v1/af_heart-draft.mp3", "public/examples/podcast.webp",
      "src/tools/video-libraries.js", "src/tools/video-worker.js", "src/tools/mono.js",
      "scripts/loop/collect.mjs", "scripts/loop/package-coverage.mjs", "scripts/bench/scores.mjs",
      "scripts/qa/flows.mjs", "scripts/voice/gate.mjs", "tests/discovery-sets.mjs",
    ]) {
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

test("checks run on GitHub-hosted machines with a read-only token and no secrets", async () => {
  const hosted = ["ubuntu-latest", "ubuntu-24.04-arm", "macos-latest", "windows-latest", "windows-11-arm"];
  for (const [name, count] of [["check.yml", 2], ["local-package.yml", 3]]) {
    const yml = await read(`workflows/${name}`);
    const jobs = yml.split(/^jobs:$/m)[1].split(/^ {2}(?=[\w-]+:$)/m).slice(1);
    assert.equal(jobs.length, count, name);
    for (const job of jobs) {
      const runsOn = job.match(/^ {4}runs-on: (.+)$/m)?.[1];
      const systems = runsOn === "${{ matrix.os }}" ? job.match(/^ {8}os: \[(.+)\]$/m)[1].split(", ") : [runsOn];
      for (const [, os] of job.matchAll(/^ {10}- os: (.+)$/gm)) systems.push(os);
      for (const os of systems) assert.ok(hosted.includes(os), `${name}: ${os}`);
    }
    assert.equal(yml.match(/^ *permissions:/gm).length, 1, name);
    assert.match(yml, /^permissions:\n {2}contents: read\n\n/m, name);
    assert.doesNotMatch(yml, /self-hosted\n|pull_request_target|workflow_run|secrets[.[]|github\.token|github\.repository\b/, name);
  }
});

test("only the latest matching main push can authorize npm publication", async t => {
  if (spawnSync("jq", ["--version"]).error?.code === "ENOENT") return t.skip("jq is unavailable");
  const yml = await read("workflows/publish-npm.yml");
  const filter = yml.match(/^  CHECK_IS_GREEN: >-\n((?: {4}.+\n)+)/m)[1].trim();
  const green = { head_sha: "abc", head_branch: "main", event: "push", head_repository: { full_name: "example/tool" },
    run_number: 1, status: "completed", conclusion: "success" };
  function check(runs, expected) {
    const result = spawnSync("jq", ["-e", "--arg", "sha", "abc", "--arg", "repo", "example/tool", filter],
      { input: JSON.stringify({ workflow_runs: runs }), encoding: "utf8" });
    assert.equal(result.status, expected ? 0 : 1, result.stderr || JSON.stringify(runs));
  }
  check([], false);
  check([green], true);
  for (const mismatch of [{ head_sha: "def" }, { head_branch: "dev" }, { event: "pull_request" },
    { head_repository: { full_name: "fork/tool" } }]) check([{ ...green, ...mismatch }], false);
  for (const state of [{ status: "in_progress", conclusion: null }, { conclusion: "cancelled" }, { conclusion: "failure" }]) {
    const newer = { ...green, ...state, run_number: 2 };
    check([green, newer], false);
    check([newer, green], false);
    check([newer, { ...green, run_number: 3 }], true);
  }
});
