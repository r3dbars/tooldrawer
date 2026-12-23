// Production serves the released commit: read-only checks of https://tooldrawer.app after a release.
//
// The newest live-* tag (scripts/release.mjs tags a commit only after its deploy passed) names the
// commit that should be live. The proof checks it out in a scratch worktree, builds it, and runs its
// Worker in-process (scripts/proof/served-expected.mjs) to learn what that commit serves. Then it
// asks the live site for the same things and compares:
//   - /health and /api/status name that commit, its build and its pinned models;
//   - that commit's own MCP smoke test (tests/mcp-smoke.mjs) passes against the site;
//   - every route, bundle, chunk, public text file and MCP tools/list and resources/read body is
//     byte-identical, after normalizing the one build-path-dependent chunk id (lib/served.mjs);
//   - a string each commit in the latest release range added to served code is in what is served.
// It never deploys or writes anything. Smoke and replay requests carry X-ToolDrawer-Probe: smoke.
//
// PROOF_SITE overrides the target URL. PROOF_SITE=local serves the live tag with `wrangler dev` on a
// 93xx port (PROOF_PORT) in a heavy-job slot (waiting up to PROOF_SLOT_WAIT_MIN, default 45) and
// checks that instead. Production cannot be broken on purpose, so each mutation serves a broken copy
// of the live tag locally and expects a failure.
import { execFileSync, spawn } from "node:child_process";
import { constants, cpSync, existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { acquireSlot, waitingFor } from "../../loop/slots.mjs";
import { check } from "../contract.mjs";
import { sha256, normalize } from "../lib/served.mjs";

const PRODUCTION = "https://tooldrawer.app";
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 }).trim();
const HEX40 = /^[0-9a-f]{40}$/;

// Newest first, by tag date. Annotated tags peel to their commit.
function liveTags(root) {
  return git(root, "for-each-ref", "--sort=-creatordate", "--format=%(refname:short) %(*objectname) %(objectname)", "refs/tags/live-*")
    .split("\n").filter(Boolean).map(line => { const [tag, peeled, own] = line.split(" "); return { tag, sha: peeled || own }; });
}

function checkoutAt(root, sha, label, edits = []) {
  const dir = join(os.tmpdir(), "td-proof-prod-" + label + "-" + process.pid + "-" + Date.now());
  git(root, "worktree", "add", "--detach", "--quiet", dir, sha);
  try {
    const nm = join(root, "node_modules");
    // A symlink outside the checkout changes Bun's module order, local names
    // and chunk hashes. Build with the same layout as the release checkout.
    if (existsSync(nm)) cpSync(realpathSync(nm), join(dir, "node_modules"), {
      recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
    });
    for (const e of edits) {
      const file = join(dir, e.file);
      const text = readFileSync(file, "utf8");
      if (e.append !== undefined) { writeFileSync(file, text + e.append); continue; }
      const at = text.indexOf(e.find);
      if (at < 0 || text.indexOf(e.find, at + 1) >= 0) throw Error("Break for " + e.file + " no longer matches the live tag exactly once; update the mutation");
      writeFileSync(file, text.slice(0, at) + e.replace + text.slice(at + e.find.length));
    }
    execFileSync("npm", ["run", "build:ui"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26 });
  } catch (err) { drop(root, dir); throw err; }
  return dir;
}
function drop(root, dir) {
  try { git(root, "worktree", "remove", "--force", dir); } catch { rmSync(dir, { recursive: true, force: true }); }
}

async function freePort(preferred) {
  const ports = preferred ? [Number(preferred)] : [9381, 9382, 9383, 9384, 9385, 9386, 9387, 9388, 9389];
  for (const port of ports) {
    const ok = await new Promise(res => { const s = createServer().once("error", () => res(false)).listen(port, "127.0.0.1", () => s.close(() => res(true))); });
    if (ok) return port;
  }
  throw Error("No free port in " + ports.join(", "));
}

// `wrangler dev` with the switches the release turns on, from a scratch checkout.
async function serveLocally(dir, release, port, log) {
  const args = ["dev", "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0",
    "--local-upstream", "127.0.0.1:" + port, "--persist-to", join(dir, ".wrangler-proof"), "--show-interactive-dev-session=false",
    "--var", "RELEASE_SHA:" + release, "--var", "MCP_METRICS:on", "--var", "MCP_POSTHOG:on", "--var", "APP_METRICS:on"];
  // Not detached: wrangler and workerd stay in this proof's process group, which the runner stops
  // on a timeout. A normal stop ends the whole tree here.
  const child = spawn("wrangler", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  let tail = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", d => { tail = (tail + d).slice(-2000); });
  const tree = pid => {
    let kids = [];
    try { kids = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number); } catch {}
    return [pid, ...kids.flatMap(tree)];
  };
  const signal = (pids, sig) => { for (const p of pids) try { process.kill(p, sig); } catch {} };
  const stop = async () => {
    const pids = tree(child.pid);
    signal(pids, "SIGTERM");
    for (let i = 0; i < 20 && pids.some(alive); i++) await delay(250);
    signal(pids, "SIGKILL");
  };
  const origin = "http://127.0.0.1:" + port;
  for (let i = 0; i < 240; i++) {
    if (child.exitCode !== null) break;
    try { if ((await fetch(origin + "/health", { signal: AbortSignal.timeout(2000) })).ok) { log("local Worker up on " + origin); return { origin, stop }; } } catch {}
    await delay(500);
  }
  await stop();
  throw Error("wrangler dev did not answer /health on port " + port + ": " + tail.split("\n").filter(Boolean).slice(-3).join(" | "));
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function get(url, init = {}) {
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { ...init, headers: { "X-ToolDrawer-Probe": "smoke", ...(init.headers || {}) }, signal: AbortSignal.timeout(30000) });
      return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
    } catch (err) { last = err; await delay(1000 * (attempt + 1)); }
  }
  throw Error("Could not fetch " + new URL(url).pathname + ": " + (last?.cause?.code || last?.message));
}
const json = async (url, init) => { const r = await get(url, init); return { status: r.status, body: JSON.parse(r.bytes.toString("utf8")) }; };

async function replay(origin, requests) {
  const out = new Array(requests.length);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let i; (i = next++) < requests.length;) {
      const r = requests[i];
      const res = await get(origin + r.path, { method: r.method, body: r.body, headers: r.body ? { "content-type": "application/json" } : {} });
      const n = normalize(res.bytes);
      out[i] = { status: res.status, sha256: sha256(n.bytes), raw_sha256: sha256(res.bytes), text: n.bytes.toString("utf8") };
    }
  }));
  return out;
}

function runSmoke(checkout, target) {
  try {
    const out = execFileSync("node", ["tests/mcp-smoke.mjs", target], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 300000, env: { ...process.env, QA_RUN: "" } });
    return { code: 0, out };
  } catch (err) {
    return { code: err.status ?? 1, out: String(err.stdout || ""), err: String(err.stderr || "").split("\n").find(l => l.startsWith("Error")) || "" };
  }
}

// String literals a commit added to served code (src/ or public/) that the release serves and the
// previous release's tree did not contain. One per commit, so each commit in the range is visible.
function releaseMarkers(root, prev, live, expectedCorpus) {
  const rows = [];
  for (const c of git(root, "rev-list", "--no-merges", "--reverse", prev + ".." + live).split("\n").filter(Boolean)) {
    const files = git(root, "diff-tree", "--no-commit-id", "--name-only", "-r", c).split("\n").filter(f => /^(src|public)\//.test(f));
    if (!files.length) { rows.push({ commit: c.slice(0, 8), marker: null, why: "changes no served file" }); continue; }
    const added = git(root, "show", "--format=", "--unified=0", c, "--", ...files).split("\n").filter(l => l.startsWith("+") && !l.startsWith("+++"));
    const seen = new Set();
    let marker = null;
    for (const line of added) {
      for (const m of line.matchAll(/"([^"\\]{14,100})"|'([^'\\]{14,100})'|`([^`\\$]{14,100})`/g)) {
        const s = m[1] ?? m[2] ?? m[3];
        if (seen.has(s) || !/[a-z]{3}/i.test(s) || !/[ _.-]/.test(s) || seen.size > 60) continue;
        seen.add(s);
        if (!expectedCorpus.includes(s)) continue;
        try { execFileSync("git", ["grep", "-F", "-q", "-e", s, prev, "--", "src", "public"], { cwd: root, stdio: "ignore" }); continue; } catch {}
        marker = s;
        break;
      }
      if (marker) break;
    }
    rows.push({ commit: c.slice(0, 8), marker, why: marker ? null : "no string literal it added is served (code-only or build-time change)" });
  }
  return rows;
}

const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const proof = {
  id: "production",
  title: "Production serves the newest live tag, byte for byte",
  needs: ["production", "network"],
  mutations: [
    { id: "status-field-dropped", describe: "A Worker built from the live tag whose /api/status omits manifest_sha, served locally",
      env: { PROOF_SITE: "local" }, serve: { edits: [{ file: "src/worker/status.js", find: "    manifest_sha: sha,\n", replace: "" }] } },
    { id: "tool-description-changed", describe: "A Worker built from the live tag with find_tool's description reworded, served locally",
      env: { PROOF_SITE: "local" }, serve: { edits: [{ file: "src/worker/index.js", find: "Search ToolDrawer's tools by the result the user wants.", replace: "Search ToolDrawer's tools." }] } },
    { id: "bundle-changed", describe: "A Worker built from the live tag with one extra statement in the panel bundle, served locally",
      env: { PROOF_SITE: "local" }, serve: { edits: [{ file: "src/ui/embedded.js", append: "\nglobalThis.tdProofMutation = 1;\n" }] } },
    { id: "stale-release", describe: "The live tag's Worker served locally but reporting the previous live tag as its release",
      env: { PROOF_SITE: "local" }, serve: { release: "previous" } },
  ],
  async run(ctx) {
    const checks = [];
    const evidence = {};
    const cleanup = [];
    try {
      git(ctx.root, "fetch", "--quiet", "--tags", "origin");
      const tags = liveTags(ctx.root);
      const [live, prev] = tags;
      // No tag to compare against is a setup failure, not a finding about production.
      if (!live || !prev || !HEX40.test(live.sha) || !HEX40.test(prev.sha)) throw Error("Need two live-* tags naming commits; found " + tags.length);
      evidence.live_tag = live.tag;
      evidence.previous_tag = prev.tag;

      const local = ctx.env.PROOF_SITE === "local";
      let target = local ? null : (ctx.env.PROOF_SITE || PRODUCTION).replace(/\/+$/, "");
      const clean = checkoutAt(ctx.root, live.sha, "live");
      cleanup.push(() => drop(ctx.root, clean));
      ctx.log("built " + live.tag + " in a scratch worktree");

      if (local) {
        const serve = ctx.mutation?.serve || {};
        const served = serve.edits?.length ? checkoutAt(ctx.root, live.sha, "broken", serve.edits) : clean;
        if (served !== clean) cleanup.push(() => drop(ctx.root, served));
        const release = serve.release === "previous" ? prev.sha : live.sha;
        const slot = await acquireSlot({ owner: "proof:production:" + (ctx.mutation?.id || "local"), home: ctx.env.TOOLDRAWER_SLOT_HOME,
          timeoutMs: (Number(ctx.env.PROOF_SLOT_WAIT_MIN) || 45) * 60000, onWait: slots => ctx.log(waitingFor(slots)) });
        cleanup.push(slot.release);
        const port = await freePort(ctx.env.PROOF_PORT);
        const server = await serveLocally(served, release, port, ctx.log);
        cleanup.push(server.stop);
        target = server.origin;
      }
      evidence.target = local ? "local wrangler dev" : target;

      // What the live tag serves, from its own Worker in-process.
      const bodies = join(clean, ".proof-bodies");
      const expected = JSON.parse(execFileSync("node", [join(ctx.root, "scripts/proof/served-expected.mjs"), clean, target, live.sha, bodies],
        { cwd: ctx.root, encoding: "utf8", maxBuffer: 1 << 28 }));
      const expectedCorpus = readdirSync(bodies).map(f => readFileSync(join(bodies, f), "utf8")).join("\n");

      // Identity: /health and /api/status name the live tag's commit and build.
      const healthStart = await json(target + "/health");
      checks.push(check("/health release is the newest live tag", healthStart.status === 200 && healthStart.body.release === live.sha, live.sha, healthStart.body.release));
      checks.push(check("/health app_build is the live tag's build", healthStart.body.app_build === expected.app_build, expected.app_build, healthStart.body.app_build));

      const status = await json(target + "/api/status");
      const s = status.body;
      const want = expected.status;
      checks.push(check("/api/status answers ok", status.status === 200 && s.ok === true, "200 ok:true", status.status + " ok:" + s.ok));
      checks.push(check("/api/status release, build and version", s.release === live.sha && s.app_build === expected.app_build && s.version === expected.version,
        [live.sha.slice(0, 12), expected.app_build, expected.version].join(" "), [String(s.release).slice(0, 12), s.app_build, s.version].join(" ")));
      const modelFiles = readFileSync(join(clean, "src/tools/model-files.json"), "utf8");
      const lockSha = sha256(JSON.stringify(JSON.parse(modelFiles)));
      checks.push(check("/api/status manifest_sha is the tag's model lock", s.manifest_sha === lockSha, lockSha.slice(0, 16), String(s.manifest_sha).slice(0, 16)));
      checks.push(check("/api/status models match the tag's pinned models", sameList(s.models, want.models) && s.models?.length > 0 && s.models.every(m => m.bytes > 0 && m.files > 0) === true,
        want.models.map(m => m.id).join(","), (s.models || []).map(m => m.id + ":" + m.files).join(",")));
      checks.push(check("/api/status tool counts", sameList(s.tools, want.tools) && s.tools.live > 0 && s.tools.live <= s.tools.total, JSON.stringify(want.tools), JSON.stringify(s.tools)));
      checks.push(check("/api/status reporting switches are on", sameList(s.metrics, { app: "on", mcp: "on", posthog: "on" }), "app,mcp,posthog on", JSON.stringify(s.metrics)));
      const mirror = await json(target + "/api/status?check=mirror");
      checks.push(check("/api/status?check=mirror reaches the model mirror", mirror.status === 200 && mirror.body.checks?.mirror === "ok" && Number.isFinite(mirror.body.checks?.ms),
        "200 mirror ok", mirror.status + " mirror " + mirror.body.checks?.mirror + " " + mirror.body.checks?.ms + " ms"));

      // The live tag's own release smoke test, run from its checkout against the target.
      const smoke = runSmoke(clean, target);
      const smokeTools = smoke.out.match(/^Tools & annotations OK: (.*)$/m)?.[1].split(", ") || [];
      const routes = (smoke.out.match(/^App route \S+ OK/gm) || []).length;
      const pages = (smoke.out.match(/^Static page \S+ OK/gm) || []).length;
      evidence.smoke = { exit: smoke.code, app_routes: routes, static_pages: pages, tools: smokeTools.length };
      checks.push(check("live tag's mcp-smoke passes", smoke.code === 0 && /ALL TOOLDRAWER SMOKE CHECKS PASSED/.test(smoke.out), "exit 0, ALL ... PASSED", "exit " + smoke.code + (smoke.err ? " " + smoke.err : "")));
      checks.push(check("mcp-smoke saw the tag's tool list", sameList(smokeTools, expected.tools["/mcp"].map(t => t.name)) && routes > 0,
        expected.tools["/mcp"].length + " tools, app routes > 0", smokeTools.length + " tools, " + routes + " app routes, " + pages + " static pages"));

      // The served bytes.
      const observed = await replay(target, expected.requests);
      const mism = expected.requests.map((r, i) => ({ r, o: observed[i] })).filter(({ r, o }) => r.status !== o.status || r.sha256 !== o.sha256);
      const rawSame = expected.requests.filter((r, i) => r.raw_sha256 === observed[i].raw_sha256 && r.status === observed[i].status).length;
      evidence.bodies = { compared: expected.requests.length, identical: expected.requests.length - mism.length, raw_identical: rawSame,
        normalized_paths: expected.requests.filter(r => r.normalized).map(r => r.key), capped: expected.capped,
        mismatched: mism.slice(0, 12).map(({ r, o }) => r.key + " " + r.status + "/" + o.status) };
      checks.push(check("every served route, bundle, chunk and public file matches the tag's build", mism.length === 0 && !expected.capped && expected.requests.length > 100,
        expected.requests.length + " of " + expected.requests.length, (expected.requests.length - mism.length) + " of " + expected.requests.length + (mism.length ? "; first: " + mism.slice(0, 3).map(({ r }) => r.key).join(", ") : "")));
      for (const path of ["/mcp", "/mcp/claude"]) {
        const i = expected.requests.findIndex(r => r.key === "POST " + path + " tools/list");
        const got = JSON.parse(observed[i].text).result?.tools || [];
        const want = expected.tools[path];
        const names = sameList(got.map(t => t.name), want.map(t => t.name));
        const changed = want.filter((t, k) => got[k]?.description !== t.description).map(t => t.name);
        checks.push(check(path + " tools/list names and descriptions match the tag", names && !changed.length,
          want.length + " tools, 0 descriptions differ", got.length + " tools, " + changed.length + " differ" + (changed.length ? " (" + changed.slice(0, 4).join(", ") + ")" : "")));
      }

      // A marker from each commit in the latest release range.
      const servedCorpus = observed.map(o => o.text).join("\n");
      const markers = releaseMarkers(ctx.root, prev.sha, live.sha, expectedCorpus);
      const withMarker = markers.filter(m => m.marker);
      const missing = withMarker.filter(m => !servedCorpus.includes(m.marker));
      evidence.release_range = { commits: markers.length, with_marker: withMarker.length,
        markers: markers.map(m => ({ commit: m.commit, marker: m.marker && m.marker.slice(0, 60), served: m.marker ? servedCorpus.includes(m.marker) : null, why: m.why })) };
      checks.push(check("each release-range commit's served marker is live", missing.length === 0,
        withMarker.length + " markers from " + markers.length + " commits", (withMarker.length - missing.length) + " served" + (missing.length ? "; missing from " + missing.map(m => m.commit).join(", ") : "")));

      // The same release from start to end: a deploy during the run would mix two builds.
      const healthEnd = await json(target + "/health");
      // About the environment, not the release: infra, so it never counts as catching a mutation.
      checks.push({ ...check("/health release unchanged during the run", healthEnd.body.release === healthStart.body.release, healthStart.body.release, healthEnd.body.release), infra: true });
      return { checks, evidence };
    } finally {
      for (const f of cleanup.reverse()) { try { await f(); } catch {} }
    }
  },
};
