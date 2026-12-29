// Releases from r3dbars/tooldrawer are on hold: see docs/distribution.md. A check never writes to GitHub or Cloudflare.
//
//   npm run release                       check the current commit and print the exact publish command
//   npm run release -- --publish <sha>    go live. Only the owner decides that
//   --flux-beta                          include desktop Image Generator (off by default). Omit on the next release to disable.
//   --allow-regression "<reason>"         accept the scores that got worse. The reason is recorded
//   --allow-package-drift "<reason>"      private releases only: accept a different CLI package
//   --integrity <sha512-SRI>             required reviewed archive digest for public releases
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
const checklist = "scripts/release-recovery/README.md";
const recovery = "Stop and reconcile the Worker, main and tags using " + checklist + " before any repair.";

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
export function packedFiles(spec, integrity) {
  const dir = mkdtempSync(join(tmpdir(), "tooldrawer-pack-"));
  try {
    execFileSync("npm", ["pack", spec, "--silent", "--pack-destination", dir], { stdio: ["ignore", "ignore", "pipe"] });
    const archive = join(dir, readdirSync(dir).find(name => name.endsWith(".tgz")));
    if (integrity) requireArchiveIntegrity(readFileSync(archive), integrity);
    execFileSync("tar", ["-xzf", archive, "package"], { cwd: dir });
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

export function requireArchiveIntegrity(bytes, integrity) {
  requireState("sha512-" + createHash("sha512").update(bytes).digest("base64") === integrity,
    "Archive differs from the reviewed SHA-512 integrity.");
}

function checkPublicPackage(integrity, allowDrift, compare) {
  requireState(!allowDrift, "Public releases cannot allow package drift.");
  requireState(/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity), "Supply the reviewed --integrity SHA-512 value.");
  compare(undefined, { integrity });
}

const LOCAL_PACKAGE_DIR = fileURLToPath(new URL("../packages/tooldrawer", import.meta.url));
// The same version number must mean the same files. The owner can accept a difference with a reason.
export function requireSamePackage(spec = packageVersion(), { allow = null, integrity, files = packedFiles, log = console.log } = {}) {
  const changed = changedFiles(files(spec, integrity), files(LOCAL_PACKAGE_DIR, integrity));
  if (!changed.length) return changed;
  const list = changed.slice(0, 20).map(file => "  " + file).join("\n") + (changed.length > 20 ? "\n  and " + (changed.length - 20) + " more" : "");
  const what = spec + " on npm differs from packages/tooldrawer in " + changed.length + " file" + (changed.length === 1 ? "" : "s") + ":\n" + list;
  requireState(!integrity, what + "\nReview the package again.");
  requireState(allow, what + "\nStop and review the package using " + checklist + ". " +
    "Only private releases can accept an owner-approved --allow-package-drift exception.");
  log(what + "\nAllowed by --allow-package-drift: " + allow);
  return changed;
}

export function requirePublishedPackage(spec = packageVersion(),
  view = s => execFileSync("npm", ["view", s, "version"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) {
  let found = "", why = "";
  // npm exits with E404 for a version it does not have.
  try { found = String(view(spec)).trim(); } catch (error) { why = String(error.stderr || error.message).match(/E\d{3}|ENOTFOUND|ETIMEDOUT/)?.[0] || "error"; }
  const result = !found ? why || "nothing" : /^\d+\.\d+\.\d+$/.test(found) ? "version " + found : "an invalid response";
  requireState(found === spec.slice(spec.lastIndexOf("@") + 1),
    "npm view " + spec + " found " + result + ". " +
    "The advertised package could not be verified. Stop and check its version and integrity using " + checklist + ".");
}

// Only a separate reviewed code change can lift the hold. No CLI or environment override.
const PUBLIC_RELEASE_HOLD = true;
const repository = "r3dbars/tooldrawer";
function originUrl(read = git) {
  const url = read("remote", "get-url", "--all", "origin");
  requireState(url && !url.includes("\n") && read("remote", "get-url", "--push", "--all", "origin") === url,
    "Use one matching origin for fetching and pushing a release.");
  return url;
}

function publicOrigin(url, localHistory = false) {
  const repo = url.match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)r3dbars\/(tooldrawer(?:-dev)?)(?:\.git)?\/?$/i)?.[1]?.toLowerCase();
  if (repo === "tooldrawer-dev" || (localHistory && url.startsWith("/"))) return false;
  requireState(!PUBLIC_RELEASE_HOLD, "Public repository releases are on hold. See docs/distribution.md.");
  requireState(repo === "tooldrawer", "Unknown release origin.");
  return true;
}

// A branch name or local merge commit alone does not prove that the PR landed.
async function requireCheckedMerge(sha, get) {
  const response = await get("https://api.github.com/repos/" + repository + "/commits/" + sha + "/pulls", {
    signal: AbortSignal.timeout(10000), cache: "no-store", redirect: "error",
  });
  requireState(response.ok, "Could not verify the merged release PR.");
  const pulls = await response.json();
  requireState(pulls.some(pr => pr.merged_at && pr.merge_commit_sha === sha &&
    pr.base?.ref === "main" && pr.head?.ref === "dev" &&
    pr.base.repo?.full_name === repository && pr.head.repo?.full_name === repository),
    "Expected the exact merge of a dev to main PR in " + repository + ".");
  const checks = await get("https://api.github.com/repos/" + repository +
    "/actions/workflows/check.yml/runs?head_sha=" + sha + "&branch=main&event=push&per_page=100", {
    signal: AbortSignal.timeout(10000), cache: "no-store", redirect: "error",
  });
  requireState(checks.ok, "Could not verify Check.");
  const latest = (await checks.json()).workflow_runs.filter(run => run.head_sha === sha &&
    run.head_branch === "main" && run.event === "push" && run.head_repository?.full_name === repository)
    .sort((a, b) => b.run_number - a.run_number)[0];
  requireState(latest?.status === "completed" && latest.conclusion === "success", "Latest main Check must pass.");
}

export function verify(sha, fromOrigin = null, { git: gitOut = git, run: exec = run, historical = false } = {}) {
  requireState(!gitOut("rev-parse", "--show-prefix"), "Release from the checkout root only.");
  const origin = originUrl(gitOut);
  const isPublic = publicOrigin(origin, historical || !!fromOrigin);
  if (fromOrigin) requireState(origin === fromOrigin, "Release checkouts must have the same origin.");
  requireState(!isPublic || (!historical && !fromOrigin), "Public releases cannot use --from-dev.");
  const branch = gitOut("branch", "--show-current");
  if (isPublic) requireState(branch === "main" || !branch, "Use main or a detached checkout of the merged commit.");
  else requireState(branch === "dev", "Release from dev only.");
  requireState(!gitOut("status", "--porcelain"), "Commit your changes before releasing.");
  requireState(gitOut("rev-parse", "HEAD") === sha, "The reviewed commit has changed.");
  exec("git", "fetch", "--tags", "origin", "refs/heads/main:refs/remotes/origin/main", "refs/heads/dev:refs/remotes/origin/dev");
  if (isPublic) {
    requireState(gitOut("rev-parse", "origin/main") === sha, "Check the exact merged origin/main commit.");
  } else if (fromOrigin) {
    requireState(gitOut("merge-base", "origin/dev", sha) === sha, "Candidate must be in the history of origin/dev.");
    requireState(gitOut("rev-parse", "origin/main") !== sha, "Candidate is already on main.");
  } else {
    requireState(gitOut("rev-parse", "origin/dev") === sha, "Local dev must match origin/dev.");
  }
  if (!isPublic) requireState(gitOut("merge-base", "origin/main", sha) === gitOut("rev-parse", "origin/main"),
    "Integrate the latest main into dev and review again.");
  requireState(!gitOut("tag", "--points-at", sha, "--list", "live-*"), "Local release tag found. " + recovery);
  return origin;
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
  const index = rest.indexOf("--integrity");
  const integrity = index < 0 ? null : rest.splice(index, 2)[1];
  requireState(index < 0 || /^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity), "Invalid --integrity.");
  const beta = rest.indexOf("--flux-beta");
  if (beta >= 0) rest.splice(beta, 1);
  const publish = rest.length === 2 && rest[0] === "--publish" && rest[1] === sha;
  requireState(!rest.length || publish, "Run npm run release to check the current commit first.");
  return { publish, allow, allowDrift, ...(integrity && { integrity }), ...(beta >= 0 && { fluxBeta: true }) };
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
    fromOrigin = verify(head, null, { historical: true });
    const root = realpathSync(directory);
    requireState(root !== process.cwd(), "Use a separate clean checkout for --from-dev.");
    selection = " --from-dev " + sha + " " + shellArg(root);
    process.chdir(root);
  }
  const { publish, allow, allowDrift, integrity, fluxBeta = false } = parseReleaseArgs(args, sha);
  Object.assign(process.env, releaseMode(false).env);
  console.log("Desktop Image Generator beta: " + (fluxBeta ? "on" : "off"));
  const origin = verify(sha, fromOrigin);
  const isPublic = !historical && publicOrigin(origin);
  if (isPublic) await requireCheckedMerge(sha, fetch);
  else requireState(!integrity, "--integrity is for public releases only.");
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
  if (isPublic) checkPublicPackage(integrity, allowDrift, requireSamePackage);
  const drift = isPublic ? [] : target.requireSamePackage(undefined, { allow: allowDrift });
  run("node", "scripts/models.mjs", "--verify");
  run("node", "scripts/verify-local-package.mjs", "--release", "--skip-models", "--perf", "warn");
  run("npm", "run", "check");
  if (fluxBeta) target.checkFluxBeta();
  requireState(verify(sha, fromOrigin) === origin, "Release origin changed during checks.");
  const gate = target.requireScores(sha, { allow });
  const allowFlag = (integrity ? " --integrity " + integrity : "") + (allow ? " --allow-regression " + shellArg(allow) : "") +
    (allowDrift ? " --allow-package-drift " + shellArg(allowDrift) : "");
  if (!publish) {
    console.log("Checked only. After approval run npm run release --" + selection + " --publish " + sha + releaseMode(fluxBeta).flag + allowFlag);
    return;
  }

  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  await target.publishRelease(sha, "live-" + date + "-" + sha.slice(0, 7), { origin, secrets, gate, allow, integrity, fluxBeta, allowDrift: drift.length ? allowDrift : null });
}

// The published release becomes the next baseline: keep its scores and the fact it shipped.
function recordRelease(sha) {
  writeGateScores("release", [score({ check: "release", metric: "published", value: 1, unit: "bool", better: "none", git: { commit: sha, dirty: false } })],
    { save: true, log: console.log });
  saveCommit(sha);
}

// Read-only beta preflight. History can rule a version out, but it cannot
// prove prior health or qualify a target for restoration.
export function rollbackTarget(read, sha) {
  const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  try {
    const deployments = JSON.parse(read("deployments", "list", "--json"));
    deployments.sort((a, b) => b.created_on.localeCompare(a.created_on));
    for (const version of new Set(deployments.filter(d => d.versions.length === 1 && d.versions[0].percentage === 100).map(d => d.versions[0].version_id))) {
      if (!id.test(version)) continue;
      const { id: viewed, resources, annotations } = JSON.parse(read("versions", "view", version, "--json"));
      const prior = annotations?.["workers/message"]?.match(/^ToolDrawer ([0-9a-f]{40})$/)?.[1];
      if (viewed !== version || !prior || prior === sha) continue;
      // Older versions may predate a binding. If present, it must be unambiguous
      // and agree with the annotated prior SHA and the beta-off requirement.
      const matches = (name, text) => {
        const bindings = resources.bindings.filter(binding => binding.name === name);
        return !bindings.length || (bindings.length === 1 && bindings[0].type === "plain_text" && bindings[0].text === text);
      };
      if (matches("RELEASE_SHA", prior) && matches("FLUX_BETA", "0")) return version;
    }
  } catch { /* An unreadable answer is not a safe target. */ }
  return null;
}

// Public main has already moved through a PR. Only private releases advance main here.
export async function publishRelease(sha, tag, {
  origin, secrets, integrity, compare = requireSamePackage, fluxBeta = false, site = "https://tooldrawer.app", run: exec = run, git: readGit = git,
  fetch: get = fetch, delay: wait = delay, log = console.log, published = requirePublishedPackage,
  wrangler: wranglerBin = wrangler, gate = null, allow = null, allowDrift = null, recordPublished = recordRelease,
  read = (...args) => execFileSync(wranglerBin, args, { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "inherit"] }),
} = {}) {
  // A failed child process can include the entire command and its output in
  // the error. Never turn either into recovery instructions.
  function gitOut(...args) {
    try { return readGit(...args); }
    catch { throw Error("The git " + args[0] + " result is unreadable."); }
  }
  const url = originUrl(gitOut);
  const isPublic = publicOrigin(url);
  requireState(!origin || origin === url, "Release origin changed before deployment.");
  const healthHeaders = qaRunHeaders();
  published();
  const mainRef = "refs/heads/main", liveTags = "refs/tags/live-*", ref = "refs/tags/" + tag;
  // Include main in the same read as the tags. A separate observation can
  // already be stale when the listing or push receipt arrives.
  function remoteRefs(...tags) {
    const refs = [...tags, mainRef];
    requireState(originUrl(gitOut) === url, "Release origin changed.");
    const output = gitOut("ls-remote", "origin", ...refs);
    requireState(originUrl(gitOut) === url, "Release origin changed.");
    const result = new Map();
    for (const row of output ? output.split("\n") : []) {
      const [id, name, ...extra] = row.split("\t");
      const requested = refs.includes(name) || (refs.includes(liveTags) && name?.startsWith("refs/tags/live-"));
      requireState(requested && /^[a-f0-9]{40}$/.test(id) && !extra.length && !result.has(name),
        "Remote refs are unreadable or ambiguous.");
      result.set(name, id);
    }
    requireState(result.has(mainRef), "Remote main is missing from the receipt.");
    return result;
  }
  const remoteMain = () => remoteRefs().get(mainRef);
  function checkPublicMain() {
    requireState(!gitOut("tag", "--points-at", sha, "--list", "live-*") && !gitOut("tag", "--list", tag),
      "Local release tag found.");
    const current = remoteRefs(liveTags);
    requireState(gitOut("rev-parse", "origin/main") === sha && current.get(mainRef) === sha,
      "Main does not match the reviewed commit.");
    for (const [name, id] of current) {
      if (name === mainRef) continue;
      requireState(name !== ref && name !== ref + "^{}" && id !== sha, "Remote release tag found.");
    }
  }
  let previousMain;
  if (isPublic) {
    requireState(/^[a-f0-9]{40}$/.test(sha) && /^live-\d{8}-[a-f0-9]{7}$/.test(tag) && tag.endsWith(sha.slice(0, 7)),
      "Expected a full SHA and matching live tag.");
    checkPublicPackage(integrity, allowDrift, compare);
    await requireCheckedMerge(sha, get);
  } else {
    previousMain = gitOut("rev-parse", "origin/main");
    requireState(remoteMain() === previousMain,
      "Remote main has moved. Integrate it into dev and review again. Nothing was deployed.");
  }
  // This preflight checks history only. Recovery requires independent evidence.
  requireState(!fluxBeta || rollbackTarget(read, sha), "Could not confirm a prior full-traffic version with the Image Generator beta off. Nothing was deployed.");
  if (isPublic) {
    try { checkPublicMain(); }
    catch (error) { throw Error(error.message + " " + recovery); }
  }
  requireState(gitOut("rev-parse", "HEAD") === sha && !gitOut("status", "--porcelain"),
    "Working tree changed. Stopping before deployment.");
  let observed = "unknown", recorded = false;
  const stopped = why => Error(why + (recorded ? " Deployment record saved." : "") +
    "\nCandidate " + sha + ", expected tag " + tag + "." +
    "\nLast health SHA: " + observed + ". Current traffic is unconfirmed. " + recovery);
  const mode = releaseMode(fluxBeta);
  Object.assign(process.env, mode.env);
  process.env.TOOLDRAWER_DEPLOY = "release"; // scripts/guard-deploy.mjs refuses a deploy without it
  try {
    exec(wranglerBin, "deploy", "--tag", tag, "--message", "ToolDrawer " + sha, "--var", "RELEASE_SHA:" + sha,
      ...mode.worker, "--var", "MCP_METRICS:on", "--var", "MCP_POSTHOG:on", "--var", "APP_METRICS:on",
      ...(secrets ? ["--secrets-file", secrets] : []));
  } catch { throw stopped("Cloudflare did not confirm deployment. The Worker may have changed."); }

  async function healthy() {
    try {
      const res = await get(site + "/health", {
        headers: healthHeaders, signal: AbortSignal.timeout(5000), cache: "no-store", redirect: "error",
      });
      const body = res.ok ? await res.json() : null;
      observed = typeof body?.release === "string" && /^[0-9a-f]{40}$/.test(body.release) ? body.release : "unknown";
      return body?.ok === true && observed === sha;
    } catch { observed = "unknown"; return false; }
  }

  // Only handle signals during asynchronous waits. A handler around a blocking
  // command could delay interruption until after the next write.
  async function duringWait(check) {
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
    const interrupted = signal => { console.error(stopped("Stopped by " + signal + ".").message); process.exit(1); };
    for (const signal of signals) process.on(signal, interrupted);
    try { return await check(); }
    finally { for (const signal of signals) process.off(signal, interrupted); }
  }
  await duringWait(async () => {
    for (let n = 1; n <= 10; n++) {
      if (await healthy()) break;
      if (n === 10) throw stopped("Cloudflare deployment could not be verified at " + site + "/health.");
      try { await wait(2000); }
      catch { throw stopped("Deployment health check interrupted."); }
    }
    if (!fluxBeta) return;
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
  });
  try { exec("node", "tests/mcp-smoke.mjs", site); }
  catch { throw stopped("MCP smoke check failed."); }
  // Smoke checks could have run against a different deployment during propagation.
  if (!await duringWait(healthy)) throw stopped("Candidate health could not be reconfirmed after smoke checks.");

  // Preserve the verified deployment even if a later Git write fails.
  try { recordPublished(sha); recorded = true; }
  catch { throw stopped("Release record could not be confirmed."); }
  if (isPublic) {
    try { checkPublicMain(); }
    catch (error) { throw stopped("Release verification failed before tagging: " + error.message); }
  } else {
    try {
      requireState(originUrl(gitOut) === url, "Release origin changed during smoke checks.");
      requireState(remoteMain() === previousMain, "Remote main changed during smoke checks.");
    } catch (error) { throw stopped(error.message); }
    let uncertain = false;
    try { exec("git", "push", "origin", sha + ":" + mainRef); }
    catch { uncertain = true; }
    let current;
    try { current = remoteMain(); }
    catch (error) { throw stopped((uncertain ? "Main push reply uncertain. " : "Main push unverified. ") + error.message); }
    if (uncertain) throw stopped("Main push reply uncertain. Remote main observed at " + current + ". Stopped before tagging.");
    if (current !== sha) throw stopped("Remote main differs after push.");
  }
  const allowed = gate?.allowed ? "\n\nScore regressions allowed by the owner: " + allow + "\n" +
    gate.failing.map(r => r.status + " " + r.key).join("\n") : "";
  const drifted = allowDrift ? "\n\nThe npm package differs from this commit, allowed by the owner: " + allowDrift : "";
  try {
    exec("git", "tag", "-a", tag, sha, "-m", "Health and MCP smoke checks passed on " + site + " at " +
      new Date().toISOString() + mode.flag + allowed + drifted);
  } catch { throw stopped("Local tag creation could not be confirmed."); }
  try {
    const object = gitOut("rev-parse", ref);
    requireState(/^[a-f0-9]{40}$/.test(object) && object !== sha && gitOut("rev-parse", ref + "^{}") === sha,
      "Local annotated tag differs from the candidate.");
    requireState(remoteMain() === sha, "Remote main changed before tagging.");
    try { exec("git", "push", "--no-follow-tags", "origin", ref); }
    catch { log("Tag push reply uncertain. Checking the remote receipt."); }
    const peeled = ref + "^{}";
    const receipt = remoteRefs(ref, peeled);
    requireState(receipt.get(mainRef) === sha, "Remote main changed after tagging.");
    requireState(receipt.has(ref) || receipt.has(peeled), "Remote tag is missing from the receipt.");
    requireState((!receipt.has(ref) || receipt.get(ref) === object) && (!receipt.has(peeled) || receipt.get(peeled) === sha),
      "Conflicting remote annotated tag.");
    requireState(receipt.has(ref) && receipt.has(peeled), "Incomplete remote annotated tag receipt.");
    requireState(gitOut("rev-parse", ref) === object, "Local tag changed while confirming the matching remote receipt.");
  } catch (error) { throw stopped("Tag verification failed: " + error.message); }
  log("Health and MCP checks passed. Verified remote annotated tag " + tag + " and main at " + sha + ".");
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
