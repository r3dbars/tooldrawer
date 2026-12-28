// Offline release wiring checks. Run with node --test scripts/release-flux.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { fluxBetaAssets, fluxBetaEnabled, fluxCompactEnabled } from "./build-cache.mjs";
import { checkFluxBeta, parseReleaseArgs, publishRelease, releaseMode, rollbackTarget } from "./release.mjs";
import { cloudflare, tagReceipt } from "../tests/helpers.mjs";

const sha = "a".repeat(40);
const ids = ["1", "2", "3"].map(n => n.repeat(8) + "-1111-4111-8111-111111111111");

function privateGit(main, cmd, arg, ref) {
  const receipt = tagReceipt(cmd, arg, ref, sha, { main });
  if (receipt) return receipt;
  if (cmd === "remote") return "https://github.com/r3dbars/tooldrawer-dev.git";
  if (cmd === "ls-remote" && ref === "refs/heads/main") return main + "\t" + ref;
  if (cmd === "rev-parse") return arg === "HEAD" ? sha : main;
  if (cmd === "status") return "";
  throw Error("Unexpected Git read");
}

test("only an explicit flag enables the desktop beta, including on the printed publish command", () => {
  const defaults = releaseMode(parseReleaseArgs([], sha).fluxBeta);
  assert.deepEqual(defaults.env, { TOOLDRAWER_FLUX_BETA: "0", TOOLDRAWER_FLUX_DEV: "0" });
  assert.deepEqual(defaults.worker, ["--var", "FLUX_BETA:0", "--define", "__FLUX_BETA__:false"]);
  assert.deepEqual(fluxBetaAssets(".", defaults.env), {});
  const mode = releaseMode(parseReleaseArgs(["--flux-beta"], sha).fluxBeta);
  assert.equal(mode.flag, " --flux-beta");
  const parsed = parseReleaseArgs(["--publish", sha, mode.flag.trim()], sha);
  assert.ok(parsed.publish && parsed.fluxBeta);
  assert.throws(() => parseReleaseArgs(["--flux-beta", "--flux-beta"], sha));
  assert.throws(() => parseReleaseArgs(["--flux-beta=1"], sha));
  assert.throws(() => parseReleaseArgs(["--publish", "wrong", "--flux-beta"], sha));
  assert.throws(() => parseReleaseArgs(["--allow-regression", "--flux-beta"], sha));
  assert.throws(() => releaseMode("0"));
});

test("neither release mode can inherit a compact preview from the shell", () => {
  const preview = { TOOLDRAWER_FLUX_DEV: "1", TOOLDRAWER_FLUX_COMPACT: "1", TOOLDRAWER_FLUX_BETA: "1" };
  assert.equal(fluxCompactEnabled(preview), true);
  for (const beta of [false, true]) {
    const env = { ...preview, ...releaseMode(beta).env };
    assert.equal(fluxCompactEnabled(env), false);
    assert.equal(fluxBetaEnabled(env), beta);
  }
});

test("the beta replaces loopback settings before building and dry runs the same Worker switches", () => {
  const env = { TOOLDRAWER_FLUX_DEV: "1" }, calls = [];
  checkFluxBeta((...args) => {
    assert.equal(env.TOOLDRAWER_FLUX_DEV, "0");
    assert.equal(env.TOOLDRAWER_FLUX_BETA, "1");
    calls.push(args);
  }, env);
  const assets = fluxBetaAssets(".", env);
  assert.ok(assets["/flux/delivery.js"] && assets["/flux/manifest.json"]);
  assert.ok(!Object.keys(assets).some(path => path.startsWith("/flux/files/")));
  assert.deepEqual(calls, [
    ["npm", "run", "build:ui"],
    ["node", "--test", "scripts/release-flux.test.mjs", "tests/flux-route.test.mjs"],
    ["npm", "run", "check:worker", "--", "--var", "FLUX_BETA:1", "--define", "__FLUX_BETA__:true"],
  ]);
});

for (const fail of [false, true]) test("beta smoke " + (fail ? "fails before main and directs recovery" : "passes before main"), async () => {
  let main = "b".repeat(40);
  const steps = [];
  const io = {
    fluxBeta: true, wrangler: "wrangler", read: cloudflare([{ id: ids[0], beta: "1" }, { id: ids[1], beta: "0" }]), site: "https://example.com", published() {}, log() {}, recordPublished() {},
    git: (...args) => privateGit(main, ...args),
    run(...args) {
      steps.push(args[1]);
      if (args[1] === "deploy") {
        assert.deepEqual(args.slice(args.indexOf("FLUX_BETA:1") - 1, args.indexOf("FLUX_BETA:1") + 3), releaseMode(true).worker);
      }
      if (args[3] === sha + ":refs/heads/main") main = sha;
    },
    async fetch(url, options) {
      assert.equal(options.headers["X-ToolDrawer-Probe"], "audit");
      const path = new URL(url).pathname;
      steps.push(path);
      if (path === "/health") return Response.json({ ok: true, release: sha });
      if (path === "/flux/delivery.js") return new Response("export {}", { headers: { "content-type": "text/javascript" } });
      if (path === "/generate-image") return new Response("Image Generator");
      return new Response(fail && path === "/tools" ? "" : '<a href="/generate-image">');
    },
  };
  const result = publishRelease(sha, "live-test", io);
  if (fail) {
    await assert.rejects(result, /Missing desktop beta on \/tools[^]*release-recovery/);
    assert.ok(!steps.includes("push"));
  } else {
    await result;
    assert.deepEqual(steps.slice(0, 9), ["deploy", "/health", "/", "/tools", "/generate-image", "/flux/delivery.js", "tests/mcp-smoke.mjs", "/health", "push"]);
  }
});

test("the beta preflight considers only prior versions with the beta off", () => {
  const [now, first, older] = ids;
  // Two beta uploads in a row: Cloudflare's own default would pick the first.
  assert.equal(rollbackTarget(cloudflare([{ id: now, beta: "1" }, { id: first, beta: "1" }, { id: older, beta: "0" }]), sha), older);
  assert.equal(rollbackTarget(cloudflare([{ id: now, beta: "0", sha }, { id: older, beta: "0" }]), sha), older);
  assert.equal(rollbackTarget(cloudflare([{ id: older }]), sha), older, "older than the beta setting");
  assert.equal(rollbackTarget(cloudflare([{ id: now, beta: "true" }]), sha), null);
  assert.equal(rollbackTarget(cloudflare([{ id: "--name=other", beta: "0" }]), sha), null);
  assert.equal(rollbackTarget(cloudflare([{ id: older, beta: "0", split: true }]), sha), null);
  assert.equal(rollbackTarget(() => { throw Error("offline"); }, sha), null);
  assert.equal(rollbackTarget(() => "Not JSON", sha), null);
});

test("the beta preflight rejects conflicting or unreadable version bindings", () => {
  const beta = { name: "FLUX_BETA", type: "plain_text", text: "0" };
  const release = { name: "RELEASE_SHA", type: "plain_text", text: "b".repeat(40) };
  const read = cloudflare([{ id: ids[0], sha: release.text }]);
  const target = bindings => rollbackTarget((...args) => {
    const data = JSON.parse(read(...args));
    if (args[0] === "versions") data.resources.bindings = bindings;
    return JSON.stringify(data);
  }, sha);
  assert.equal(target([beta, release]), ids[0]);
  assert.equal(target([beta, { ...release, text: sha }]), null);
  assert.equal(target([beta, { ...release, type: "secret_text" }]), null);
  assert.equal(target([beta, release, { ...release, text: sha }]), null);
  assert.equal(target([beta, release, { ...beta, text: "1" }]), null);
});

test("a beta with nothing safe to return to is not deployed, and an ordinary release still is", async () => {
  for (const fluxBeta of [true, false]) {
    const steps = [];
    const result = publishRelease(sha, "live-test", {
      fluxBeta, wrangler: "wrangler", site: "https://example.com", published() {}, log() {}, recordPublished() {},
      read: cloudflare([{ id: ids[0], beta: "1" }]),
      git: (...args) => privateGit("b".repeat(40), ...args),
      run: (...args) => { steps.push(args[1]); throw Error("stop here"); },
    });
    if (fluxBeta) await assert.rejects(result, /Nothing was deployed/);
    else await assert.rejects(result, error => /release-recovery/.test(error.message) && !/wrangler rollback/.test(error.message));
    assert.deepEqual(steps, fluxBeta ? [] : ["deploy"]);
  }
});
