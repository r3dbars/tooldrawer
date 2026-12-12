// Run from dev. A check never writes to GitHub or Cloudflare.
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
function requireState(ok, message) {
  if (!ok) throw new Error(message);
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

async function release() {
  const sha = git("rev-parse", "HEAD");
  const args = process.argv.slice(2);
  const publish = args.length === 2 && args[0] === "--publish" && args[1] === sha;
  requireState(!args.length || publish, "Run npm run release to check the current commit first.");
  verify(sha);
  run("node", "scripts/models.mjs", "--verify");
  run("npm", "run", "check");
  verify(sha);
  if (!publish) {
    console.log("Checked only. After approval run npm run release -- --publish " + sha);
    return;
  }

  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const tag = "live-" + date + "-" + sha.slice(0, 7);
  // Normal fast-forward push. Never overwrite an unrelated main commit.
  run("git", "push", "origin", sha + ":refs/heads/main");
  requireState(git("ls-remote", "origin", "refs/heads/main").split(/\s/)[0] === sha,
    "Remote main has moved. Stopping before deployment.");
  requireState(git("rev-parse", "HEAD") === sha && !git("status", "--porcelain"),
    "Working tree changed. Stopping before deployment.");
  run("wrangler", "deploy", "--tag", tag, "--message", "ToolDrawer " + sha, "--var", "RELEASE_SHA:" + sha);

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
  run("git", "tag", "-a", tag, sha, "-m", "Health and MCP smoke checks passed on " + site + " at " + new Date().toISOString());
  run("git", "push", "origin", "refs/tags/" + tag);
  console.log("Health and MCP checks passed for " + tag + ". Still on dev.");
  console.log("Signed-in host checks are pending. Run npm run verify:connectors with Claude and ChatGPT before declaring connector acceptance.");
}

release().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
