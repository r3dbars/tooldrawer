import { createHash } from "node:crypto";
import { cpSync, lstatSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";

// A short-lived scaffold target. Copy only the tests the generator patches
// or runs. Existing search examples, held-out rows and weights stay outside.
const sources = [
  "LICENSE", "AGENTS.md", "README.md", "package.json", "server.json", "src", "public/install.html",
  "public/.well-known/agent-skills", ".github/workflows/local-package.yml",
  "scripts/check-fast.mjs", "scripts/edit-video-runtime.mjs", "scripts/sync-cli-shared.mjs",
  "scripts/model-labels.mjs", "scripts/model-coverage.mjs", "scripts/args.mjs", "scripts/bench/tool-metrics.mjs",
  "scripts/build-agent-skills.mjs", "scripts/qa-matrix.mjs", "scripts/qa/telemetry-coverage-cli.mjs",
  "scripts/connector-acceptance.mjs", "scripts/tool-grade/rubric.mjs", "scripts/tool-grade/sources.mjs",
  "scripts/loop/qa-run.mjs", "tests/discovery-sets.mjs", "tests/catalog.test.mjs",
  "tests/mcp-smoke.mjs", "tests/mcp-client.mjs", "tests/model-bench.test.mjs",
  "tests/qa/embedded.spec.mjs", "tests/qa-matrix.test.mjs", "tests/loopback-model-delivery.test.mjs",
  "tests/fixtures/mcp-responses.json",
  "tests/model-download.test.mjs", "packages/tooldrawer/bin", "packages/tooldrawer/src",
  "packages/tooldrawer/test/cli-workflows.test.mjs", "packages/tooldrawer/test/receipt.test.mjs",
  "packages/tooldrawer/test/options.test.mjs", "packages/tooldrawer/test/install-skill.test.mjs",
  "packages/tooldrawer/test/mcp-stdio.test.mjs", "packages/tooldrawer/test/suite-video-probe.mjs",
  "packages/tooldrawer/package.json", "packages/tooldrawer/LICENSE",
];

const include = file => basename(file) !== "video-runtime";

// HEAD alone misses an edited catalog or template. Reuse only a patch
// generated against the same inputs, even before the edits are committed.
export function fixtureKey(root) {
  const hash = createHash("sha256");
  function add(name) {
    const file = join(root, name);
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      for (const child of readdirSync(file).filter(include).sort()) add(join(name, child));
      return;
    }
    if (!stat.isFile()) throw Error("Expected a regular scaffold source: " + name);
    hash.update(JSON.stringify([name, stat.mode, stat.size])).update(readFileSync(file));
  }
  sources.forEach(add);
  return hash.digest("hex");
}

export function copyFixture(root, dir) {
  for (const name of sources) cpSync(join(root, name), join(dir, name), { recursive: true, filter: include });
  const modules = "packages/tooldrawer/node_modules";
  symlinkSync(resolve(root, modules), join(dir, modules), "dir");
}
