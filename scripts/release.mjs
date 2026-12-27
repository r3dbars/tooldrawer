// Run from dev. A check never writes to GitHub or Cloudflare.
//
//   npm run release                       check the current commit and print the exact publish command
//   npm run release -- --publish <sha>    go live. Only the owner decides that
//   --flux-beta                          include desktop Image Generator (off by default). Omit on the next release to disable.
//   --allow-regression "<reason>"         accept the scores that got worse. The reason is recorded
//   --allow-package-drift "<reason>"      accept a CLI package that differs from the one on npm
//   --from-dev <full-commit> <checkout>   first of all flags: release an older commit from its own clean clone
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { guardArgs, isMain } from "./args.mjs";
import { score } from "./loop/contracts.mjs";
import { qaRunHeaders } from "./loop/qa-run.mjs";
import { saveCommit, writeGateScores } from "./loop/gate-scores.mjs";
import { CANDIDATE_COMMAND, gateRecords, missingRequired, parseReason, scoreGate } from "./loop/release-scores.mjs";

const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
// The wrangler pinned in package.json, never a global one.
const wrangler = fileURLToPath(new URL("../node_modules/.bin/wrangler", import.meta.url));
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
function requireState(ok, message) {
  if (!ok) throw new Error(message);
}

// The site advertises `npx -y tooldrawer` (llms.txt, tools.json, the server
// card, SKILL.md and the tool guides), and the server card names the npm
// version from server.json. That version is the one packages/tooldrawer
// publishes, so it must already be on npm before the site goes live, with the
// same files: 0.6.0 on npm and 0.6.0 here were once different products.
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

// Every file npm would install from a package spec, as path -> SHA-256.
export function packedFiles(spec) {
  const dir = mkdtempSync(join(tmpdir(), "tooldrawer-pack-"));
  try {
    execFileSync("npm", ["pack", spec, "--silent", "--pack-destination", dir], { stdio: ["ignore", "ignore", "pipe"] });
    execFileSync("tar", ["-xzf", readdirSync(dir).find(name => name.endsWith(".tgz")), "package"], { cwd: dir });
    const root = join(dir, "package");
    return new Map(readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
      const file = join(entry.parentPath, entry.name);
      return [relative(root, file).replaceAll("\\", "/"), createHash("sha256").update(readFileSync(file)).digest("hex")];
    }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
export function changedFiles(published, local) {
  return [...new Set([...published.keys(), ...local.keys()])].filter(file => published.get(file) !== local.get(file)).sort();
}

const LOCAL_PACKAGE_DIR = fileURLToPath(new URL("../packages/tooldrawer", import.meta.url));
// The same version number must mean the same files. The owner can accept a difference with a reason.
export function requireSamePackage(spec = packageVersion(), { allow = null, files = packedFiles, log = console.log } = {}) {
  const changed = changedFiles(files(spec), files(LOCAL_PACKAGE_DIR));
  if (!changed.length) return changed;
  const list = changed.slice(0, 20).map(file => "  " + file).join("\n") + (changed.length > 20 ? "\n  and " + (changed.length - 20) + " more" : "");
  const what = spec + " on npm differs from packages/tooldrawer in " + changed.length + " file" + (changed.length === 1 ? "" : "s") + ":\n" + list;
  requireState(allow, what + "\nThe site would describe a package people can't install. Raise the version and publish it first. " +
    "To release the site anyway, run again with --allow-package-drift \"<reason>\".");
  log(what + "\nAllowed by --allow-package-drift: " + allow);
  return changed;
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

function originUrl() {
  const url = git("remote", "get-url", "origin");
  requireState(git("remote", "get-url", "--push", "--all", "origin") === url,
    "Use one matching origin for fetching and pushing a historical release.");
  return url;
}

function verify(sha, fromOrigin = null) {
  requireState(!git("rev-parse", "--show-prefix"), "Release from the checkout root only.");
  // The public development branch is for review while release baselines and
  // package ordering are migrated. Stop before any fetch, build or deployment.
  const origin = originUrl();
  requireState(!/[/:]r3dbars\/tooldrawer(?:\.git)?\/?$/i.test(origin),
    "Public repository releases are on hold. See docs/distribution.md.");
  if (fromOrigin) requireState(origin === fromOrigin, "Release checkouts must have the same origin.");
  requireState(git("branch", "--show-current") === "dev", "Release from dev only.");
  requireState(!git("status", "--porcelain"), "Commit your changes before releasing.");
  requireState(git("rev-parse", "HEAD") === sha, "The reviewed commit has changed.");
  run("git", "fetch", "--tags", "origin", "refs/heads/main:refs/remotes/origin/main", "refs/heads/dev:refs/remotes/origin/dev");
  if (fromOrigin) {
    requireState(git("merge-base", "origin/dev", sha) === sha, "Candidate must be in the history of origin/dev.");
    requireState(git("rev-parse", "origin/main") !== sha, "Candidate is already on main.");
  } else {
    requireState(git("rev-parse", "origin/dev") === sha, "Local dev must match origin/dev.");
  }
  requireState(git("merge-base", "origin/main", sha) === git("rev-parse", "origin/main"),
    "Integrate the latest main into dev and review again.");
  requireState(!git("tag", "--points-at", sha, "--list", "live-*"), "Already released.");
}

// npm run release [-- --allow-regression "<reason>"] [--allow-package-drift "<reason>"]
// npm run release -- --publish <sha> [the same flags]
// npm run release -- --from-dev <full-commit> <checkout> [any of the above]: an earlier commit of dev, from its own clean clone
export function parseReleaseArgs(args, sha) {
  const rest = [...args];
  const take = flag => {
    const at = rest.indexOf(flag);
    requireState(at < 0 || !rest[at + 1]?.startsWith("--"), flag + " needs a reason in quotes.");
    return at < 0 ? null : parseReason(rest.splice(at, 2)[1], flag);
  };
  const allow = take("--allow-regression"), allowDrift = take("--allow-package-drift");
  const beta = rest.indexOf("--flux-beta");
  if (beta >= 0) rest.splice(beta, 1);
  const publish = rest.length === 2 && rest[0] === "--publish" && rest[1] === sha;
  requireState(!rest.length || publish, "Run npm run release to check the current commit first.");
  return { publish, allow, allowDrift, ...(beta >= 0 && { fluxBeta: true }) };
}

// The release runs check and local-package itself (check also runs the discovery sets), never the
// bench: that needs a heavy-job slot. Refuse in seconds, before the long checks, when the candidate
// lacks a score only `npm run score:candidate` would make. The score gate below still decides.
const RELEASE_RUNS = new Set(["check", "discovery", "local-package"]);
export function requireCandidateScores(sha, { load, metrics, log = console.log } = {}) {
  const missing = missingRequired(sha, { ...(load && { load }), ...(metrics && { metrics }) }).filter(c => !RELEASE_RUNS.has(c.check));
  if (!missing.length) return missing;
  log(`The candidate ${sha.slice(0, 7)} has no stored scores for ${missing.length} required check${missing.length === 1 ? "" : "s"} the release does not run itself: ${missing.map(c => c.id).join(", ")}.`,
    `\nRun them all with one command (clean tree; it takes a heavy-job slot itself), then release again:\n  ${CANDIDATE_COMMAND}`);
  throw Error("Release refused: missing candidate scores (" + missing.length + "). Nothing was run.");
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

const shellArg = value => "'" + value.replaceAll("'", "'\\''") + "'";

// The shell may still be configured for a loopback preview. Only the reviewed
// release flag can opt into direct delivery, the Worker route and site links.
export function releaseMode(fluxBeta = false) {
  requireState(typeof fluxBeta === "boolean", "Invalid desktop beta selection.");
  const bit = fluxBeta ? "1" : "0";
  return {
    env: { TOOLDRAWER_FLUX_DEV: "0", TOOLDRAWER_FLUX_BETA: bit },
    worker: ["--var", "FLUX_BETA:" + bit, "--define", "__FLUX_BETA__:" + fluxBeta],
    flag: fluxBeta ? " --flux-beta" : "",
  };
}

// Run the ordinary release checks first with the public defaults. Then exercise
// the optional build separately, including the exact Wrangler switches for it.
export function checkFluxBeta(exec = run, env = process.env) {
  const mode = releaseMode(true);
  Object.assign(env, mode.env);
  exec("npm", "run", "build:ui");
  exec("node", "--test", "scripts/release-flux.test.mjs", "tests/flux-route.test.mjs");
  exec("npm", "run", "check:worker", "--", ...mode.worker);
}

// A second clean clone keeps the target's dependencies, checks and build apart
// from newer work on dev. Never reset a branch or copy scores between commits.
async function release() {
  const args = process.argv.slice(2);
  const historical = args[0] === "--from-dev";
  const head = git("rev-parse", "HEAD");
  let sha = head, fromOrigin = null, selection = "";
  if (historical) {
    const [, commit, directory] = args.splice(0, 3);
    requireState(/^[0-9a-f]{40}$/.test(commit) && directory && !directory.startsWith("--"),
      "Use --from-dev <full-commit> <checkout> before the other release flags.");
    sha = commit;
    verify(head);
    fromOrigin = originUrl();
    const root = realpathSync(directory);
    requireState(root !== process.cwd(), "Use a separate clean checkout for --from-dev.");
    selection = " --from-dev " + sha + " " + shellArg(root);
    process.chdir(root);
  }
  const { publish, allow, allowDrift, fluxBeta = false } = parseReleaseArgs(args, sha);
  Object.assign(process.env, releaseMode(false).env);
  console.log("Desktop Image Generator beta: " + (fluxBeta ? "on" : "off"));
  verify(sha, fromOrigin);
  // Each version owns its package manifest, required benchmarks, score store,
  // pinned Wrangler binary and deployment smoke tests (relative to import.meta.url).
  const target = historical ? await import(pathToFileURL(join(process.cwd(), "scripts/release.mjs")).href)
    : { requireCandidateScores, requirePublishedPackage, requireSamePackage, requireScores, publishRelease, checkFluxBeta };
  requireState(!fluxBeta || typeof target.checkFluxBeta === "function", "This candidate does not support --flux-beta.");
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
  target.requireCandidateScores(sha);
  target.requirePublishedPackage();
  const drift = target.requireSamePackage(undefined, { allow: allowDrift });
  run("node", "scripts/models.mjs", "--verify");
  run("node", "scripts/verify-local-package.mjs", "--release", "--skip-models", "--perf", "warn");
  run("npm", "run", "check");
  if (fluxBeta) target.checkFluxBeta();
  verify(sha, fromOrigin);
  const gate = target.requireScores(sha, { allow });
  const allowFlag = (allow ? " --allow-regression " + shellArg(allow) : "") +
    (allowDrift ? " --allow-package-drift " + shellArg(allowDrift) : "");
  if (!publish) {
    console.log("Checked only. After approval run npm run release --" + selection + " --publish " + sha + releaseMode(fluxBeta).flag + allowFlag);
    return;
  }

  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  await target.publishRelease(sha, "live-" + date + "-" + sha.slice(0, 7), { secrets, gate, allow, fluxBeta, allowDrift: drift.length ? allowDrift : null });
}

// The published release becomes the next baseline: keep its scores and the fact it shipped.
function recordRelease(sha) {
  writeGateScores("release", [score({ check: "release", metric: "published", value: 1, unit: "bool", better: "none", git: { commit: sha, dirty: false } })],
    { save: true, log: console.log });
  saveCommit(sha);
}

// Cloudflare's own default is the version before the latest one. After a retried
// beta that is the first beta, so always name a version, and only one whose
// image beta was off. A retry must not return to its own failed first attempt.
// These two calls read Cloudflare and change nothing.
export function rollbackTarget(read, sha) {
  const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  try {
    const deployments = JSON.parse(read("deployments", "list", "--json"));
    deployments.sort((a, b) => b.created_on.localeCompare(a.created_on));
    for (const version of new Set(deployments.filter(d => d.versions.length === 1).map(d => d.versions[0].version_id))) {
      if (!id.test(version)) continue;
      const { resources, annotations } = JSON.parse(read("versions", "view", version, "--json"));
      if (annotations?.["workers/message"] === "ToolDrawer " + sha) continue;
      // A version from before the beta existed has no such setting.
      const beta = resources.bindings.find(binding => binding.name === "FLUX_BETA");
      if (!beta || (beta.type === "plain_text" && beta.text === "0")) return version;
    }
  } catch { /* An unreadable answer is not a safe target. */ }
  return null;
}
export const rollbackCommand = (sha, version, bin = "node_modules/.bin/wrangler") => version
  ? bin + " rollback " + version + " --message \"Roll back ToolDrawer " + sha.slice(0, 7) + "\""
  : bin + " versions view <id> --json\nand choose a version whose FLUX_BETA is 0 or missing. No such version could be confirmed. " +
    "Never roll back without a version ID, because that can bring the Image Generator beta back.";

// Deploy and prove the site before main moves, so a failed deploy or smoke
// check leaves main and the tags untouched and the same command can retry.
export async function publishRelease(sha, tag, {
  secrets, fluxBeta = false, site = "https://tooldrawer.app", run: exec = run, git: gitOut = git,
  fetch: get = fetch, delay: wait = delay, log = console.log, published = requirePublishedPackage,
  wrangler: wranglerBin = wrangler, gate = null, allow = null, allowDrift = null, recordPublished = recordRelease,
  read = (...args) => execFileSync(wranglerBin, args, { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "inherit"] }),
} = {}) {
  // Check again just before the site goes live: the check above may be minutes old.
  const healthHeaders = qaRunHeaders();
  published();
  // verify() saw origin/main inside dev. Stop if main moved since then.
  requireState(gitOut("ls-remote", "origin", "refs/heads/main").split(/\s/)[0] === gitOut("rev-parse", "origin/main"),
    "Remote main has moved. Integrate it into dev and review again. Nothing was deployed.");
  requireState(gitOut("rev-parse", "HEAD") === sha && !gitOut("status", "--porcelain"),
    "Working tree changed. Stopping before deployment.");
  // Look before the deploy, while the live version is still the one to return to.
  const previous = rollbackTarget(read, sha);
  requireState(previous || !fluxBeta, "No version with the Image Generator beta off could be confirmed on Cloudflare, so a beta could not be undone. Nothing was deployed.");
  // A failed deploy may not have replaced the live version. Rolling back then
  // would drop the version before it, so check what is live first.
  const stopped = (why, deployed = true) => Error(why + "\nMain and tags were not changed. " + (deployed
    ? "Production now serves " + sha.slice(0, 7) + ". " + (previous
      ? "To restore the last version with the image beta off run:\n  " : "Before any rollback, look at each version with:\n  ")
    : "Run node_modules/.bin/wrangler deployments list. Only if it shows ToolDrawer " + sha + " as current, " + (previous
      ? "restore the last version with the image beta off with:\n  " : "look at each version before any rollback with:\n  ")) +
    rollbackCommand(sha, previous));
  const mode = releaseMode(fluxBeta);
  Object.assign(process.env, mode.env);
  process.env.TOOLDRAWER_DEPLOY = "release"; // scripts/guard-deploy.mjs refuses a deploy without it
  try {
    exec(wranglerBin, "deploy", "--tag", tag, "--message", "ToolDrawer " + sha, "--var", "RELEASE_SHA:" + sha,
      ...mode.worker, "--var", "MCP_METRICS:on", "--var", "MCP_POSTHOG:on", "--var", "APP_METRICS:on",
      ...(secrets ? ["--secrets-file", secrets] : []));
  } catch (error) { throw stopped("Cloudflare deploy failed: " + error.message, false); }

  // Someone who stops the wait below must still learn what is live and how to go back. Only the wait: a
  // handler delays a signal until a blocking step ends, so a stopped release would go on to the next one.
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const interrupted = signal => { console.error(stopped("Stopped by " + signal + ".").message); process.exit(1); };
  for (const signal of signals) process.on(signal, interrupted);
  let live = false;
  for (let n = 0; n < 10; n++) {
    try {
      const res = await get(site + "/health", { headers: healthHeaders, signal: AbortSignal.timeout(5000), cache: "no-store" });
      if (res.ok && (await res.json()).release === sha) { live = true; break; }
    } catch { /* Allow for propagation before verifying the deployment. */ }
    await wait(2000);
  }
  for (const signal of signals) process.off(signal, interrupted);
  if (!live) throw stopped("Cloudflare deployment could not be verified at " + site + "/health.");
  if (fluxBeta) {
    try {
      for (const path of ["/", "/tools", "/generate-image", "/flux/delivery.js"]) {
        const response = await get(site + path + "?td_probe=audit", {
          headers: healthHeaders, signal: AbortSignal.timeout(10000), cache: "no-store", redirect: "error",
        });
        requireState(response.status === 200, path + " returned " + response.status);
        if (path.endsWith(".js")) {
          requireState(response.headers.get("content-type")?.includes("javascript"), "Missing delivery script.");
          await response.body?.cancel();
        } else {
          const marker = path === "/generate-image" ? "Image Generator" : 'href="/generate-image"';
          requireState((await response.text()).includes(marker), "Missing desktop beta on " + path);
        }
      }
    } catch (error) { throw stopped("Desktop beta smoke check failed: " + error.message); }
  }
  try { exec("node", "tests/mcp-smoke.mjs", site); }
  catch (error) { throw stopped("MCP smoke check failed on " + site + ": " + error.message); }

  // Normal fast-forward push. Never overwrite an unrelated main commit.
  try { exec("git", "push", "origin", sha + ":refs/heads/main"); }
  catch (error) { throw stopped("Pushing main failed: " + error.message); }
  requireState(gitOut("ls-remote", "origin", "refs/heads/main").split(/\s/)[0] === sha,
    "Remote main does not point at " + sha + " after the push. Production serves it. Check main before retrying.");
  const allowed = gate?.allowed ? "\n\nScore regressions allowed by the owner: " + allow + "\n" +
    gate.failing.map(r => r.status + " " + r.key).join("\n") : "";
  const drifted = allowDrift ? "\n\nThe npm package differs from this commit, allowed by the owner: " + allowDrift : "";
  exec("git", "tag", "-a", tag, sha, "-m", "Health and MCP smoke checks passed on " + site + " at " + new Date().toISOString() + mode.flag + allowed + drifted);
  let untagged;
  try { exec("git", "push", "origin", "refs/tags/" + tag); } catch (error) { untagged = error; }
  recordPublished(sha); // Also without the tag: the next release is compared with this one.
  if (untagged) {
    throw Error("Pushing the tag failed: " + untagged.message + "\nThe release itself is done: production and main are at " +
      sha.slice(0, 7) + ". Finish it with:\n  git push origin refs/tags/" + tag);
  }
  log("Health and MCP checks passed for " + tag + ". Still on dev.");
  log("Signed-in host checks are pending. Review npm run verify:connectors -- --status for Claude, ChatGPT and Grok Bot before declaring connector acceptance.");
}

// Run as a script; a test imports the checks without releasing.
if (isMain(import.meta)) {
  guardArgs(["release", "deploy"], import.meta);
  release().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
