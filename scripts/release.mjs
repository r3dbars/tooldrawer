// Run from dev. A check never writes to GitHub or Cloudflare.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { score } from "./loop/contracts.mjs";
import { saveCommit, writeGateScores } from "./loop/gate-scores.mjs";
import { gateRecords, parseReason, scoreGate } from "./loop/release-scores.mjs";

const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
function requireState(ok, message) {
  if (!ok) throw new Error(message);
}

// The site advertises `npx -y tooldrawer` (llms.txt, tools.json, the server
// card, SKILL.md and the tool guides), and the server card names the npm
// version from server.json. That version is the one packages/tooldrawer
// publishes, so it must already be on npm before the site goes live.
export function packageVersion(read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8")) {
  const pkg = JSON.parse(read("packages/tooldrawer/package.json"));
  const server = JSON.parse(read("server.json"));
  const listed = server.packages?.find(p => p.registryType === "npm" && p.identifier === pkg.name);
  requireState(pkg.name === "tooldrawer" && /^\d+\.\d+\.\d+$/.test(pkg.version),
    "packages/tooldrawer/package.json needs a plain version.");
  requireState(listed?.version === pkg.version && server.version === pkg.version,
    "server.json and packages/tooldrawer/package.json name different versions (" +
    (listed?.version ?? server.version) + " and " + pkg.version + "). Make them equal and review again.");
  return pkg.name + "@" + pkg.version;
}

export function requirePublishedPackage(spec = packageVersion(),
  view = s => execFileSync("npm", ["view", s, "version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) {
  let found = "", why = "";
  // npm exits with E404 for a version it does not have.
  try { found = String(view(spec)).trim(); } catch (error) { why = String(error.stderr || error.message).match(/E\d{3}|ENOTFOUND|ETIMEDOUT/)?.[0] || "error"; }
  requireState(found === spec.slice(spec.lastIndexOf("@") + 1),
    "npm view " + spec + " found " + (found ? "version " + found : why || "nothing") + ". " +
    "The site tells agents to run `npx -y tooldrawer`, which would fail without it. " +
    "Publish the package from packages/tooldrawer first, then run the release again.");
}

function verify(sha) {
  requireState(git("branch", "--show-current") === "dev", "Release from dev only.");
  requireState(!git("status", "--porcelain"), "Commit your changes before releasing.");
  requireState(git("rev-parse", "HEAD") === sha, "The reviewed commit has changed.");
  run("git", "fetch", "--tags", "origin", "main", "dev");
  requireState(git("rev-parse", "origin/dev") === sha, "Local dev must match origin/dev.");
  requireState(git("merge-base", "origin/main", sha) === git("rev-parse", "origin/main"),
    "Integrate the latest main into dev and review again.");
  requireState(!git("tag", "--points-at", sha, "--list", "live-*"), "Already released.");
}

// npm run release [-- --allow-regression "<reason>"]
// npm run release -- --publish <sha> [--allow-regression "<reason>"]
export function parseReleaseArgs(args, sha) {
  const rest = [...args];
  let allow = null;
  const at = rest.indexOf("--allow-regression");
  if (at >= 0) {
    allow = parseReason(rest[at + 1]);
    rest.splice(at, 2);
  }
  const publish = rest.length === 2 && rest[0] === "--publish" && rest[1] === sha;
  requireState(!rest.length || publish, "Run npm run release to check the current commit first.");
  return { publish, allow };
}

// The score gate (scripts/loop/release-scores.mjs): save what the checks wrote, compare with the last
// release, record the decision and save it too. Throws when the release must stop.
export function requireScores(sha, { allow = null, gate = scoreGate, write = writeGateScores, save = saveCommit, log = console.log } = {}) {
  save(sha);
  const result = gate({ head: sha, allow });
  for (const line of result.lines) log(line);
  write("release", gateRecords(result, { git: { commit: sha, dirty: false } }), { save: true, log });
  requireState(result.ok, "Release refused by the score gate (" + result.refused + ").");
  return result;
}

async function release() {
  const sha = git("rev-parse", "HEAD");
  const { publish, allow } = parseReleaseArgs(process.argv.slice(2), sha);
  verify(sha);
  // Bootstrap or rotate only the three ingestion secrets, with the approved
  // Worker version. Normal releases retain the existing Worker secrets.
  const secrets = process.env.TOOLDRAWER_SECRETS_FILE;
  if (secrets) {
    let values;
    try { values = JSON.parse(readFileSync(secrets, "utf8")); }
    catch { throw Error("Invalid telemetry secrets file."); }
    requireState(values && Object.keys(values).sort().join() === "MCP_SESSION_KEY,POSTHOG_PROJECT_TOKEN,SENTRY_DSN"
      && /^phc_[a-zA-Z0-9_-]+$/.test(values.POSTHOG_PROJECT_TOKEN)
      && /^[a-f0-9]{64}$/.test(values.MCP_SESSION_KEY)
      && /^https:\/\/[a-f0-9]{16,64}@o\d+\.ingest(?:\.[a-z]+)?\.sentry\.io\/\d+$/.test(values.SENTRY_DSN),
      "Expected only the three ToolDrawer telemetry secrets.");
  }
  requirePublishedPackage();
  run("node", "scripts/models.mjs", "--verify");
  run("node", "scripts/verify-local-package.mjs", "--release", "--skip-models", "--perf", "warn");
  run("npm", "run", "check");
  verify(sha);
  const gate = requireScores(sha, { allow });
  const allowFlag = allow ? " --allow-regression " + JSON.stringify(allow) : "";
  if (!publish) {
    console.log("Checked only. After approval run npm run release -- --publish " + sha + allowFlag);
    return;
  }

  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const tag = "live-" + date + "-" + sha.slice(0, 7);
  // Check again just before main moves: the check above may be minutes old.
  requirePublishedPackage();
  // Normal fast-forward push. Never overwrite an unrelated main commit.
  run("git", "push", "origin", sha + ":refs/heads/main");
  requireState(git("ls-remote", "origin", "refs/heads/main").split(/\s/)[0] === sha,
    "Remote main has moved. Stopping before deployment.");
  requireState(git("rev-parse", "HEAD") === sha && !git("status", "--porcelain"),
    "Working tree changed. Stopping before deployment.");
  run("wrangler", "deploy", "--tag", tag, "--message", "ToolDrawer " + sha, "--var", "RELEASE_SHA:" + sha,
    "--var", "MCP_METRICS:on", "--var", "MCP_POSTHOG:on", "--var", "APP_METRICS:on",
    ...(secrets ? ["--secrets-file", secrets] : []));

  const site = "https://tooldrawer.app";
  let live = false;
  for (let n = 0; n < 10; n++) {
    try {
      const res = await fetch(site + "/health", { signal: AbortSignal.timeout(5000), cache: "no-store" });
      if (res.ok && (await res.json()).release === sha) { live = true; break; }
    } catch { /* Allow for propagation before verifying the deployment. */ }
    await delay(2000);
  }
  requireState(live, "Cloudflare deployment could not be verified. Check production before retrying.");
  run("node", "tests/mcp-smoke.mjs", site);
  const allowed = gate.allowed ? "\n\nScore regressions allowed by the owner: " + allow + "\n" +
    gate.failing.map(r => r.status + " " + r.key).join("\n") : "";
  run("git", "tag", "-a", tag, sha, "-m", "Health and MCP smoke checks passed on " + site + " at " + new Date().toISOString() + allowed);
  run("git", "push", "origin", "refs/tags/" + tag);
  // The published release becomes the next baseline: keep its scores and the fact it shipped.
  writeGateScores("release", [score({ check: "release", metric: "published", value: 1, unit: "bool", better: "none", git: { commit: sha, dirty: false } })],
    { save: true, log: console.log });
  saveCommit(sha);
  console.log("Health and MCP checks passed for " + tag + ". Still on dev.");
  console.log("Signed-in host checks are pending. Review npm run verify:connectors -- --status for Claude, ChatGPT and Grok Bot before declaring connector acceptance.");
}

// Run as a script; a test imports the checks without releasing.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) release().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
