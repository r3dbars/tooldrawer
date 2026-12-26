// Offline release wiring checks. Run with node --test scripts/release-flux.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { fluxBetaAssets, fluxBetaEnabled, fluxCompactEnabled } from "./build-cache.mjs";
import { checkFluxBeta, parseReleaseArgs, publishRelease, releaseMode, rollbackCommand, rollbackTarget } from "./release.mjs";
import { cloudflare } from "../tests/helpers.mjs";

const sha = "a".repeat(40);
const ids = ["1", "2", "3"].map(n => n.repeat(8) + "-1111-4111-8111-111111111111");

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

for (const fail of [false, true]) test("beta smoke " + (fail ? "fails before main and reports rollback" : "passes before main"), async () => {
  let main = "b".repeat(40);
  const steps = [];
  const io = {
    fluxBeta: true, wrangler: "wrangler", read: cloudflare([{ id: ids[0], beta: "1" }, { id: ids[1], beta: "0" }]), site: "https://example.com", published() {}, log() {}, recordPublished() {},
    git: (cmd, ref) => cmd === "ls-remote" ? main : cmd === "rev-parse" ? (ref === "HEAD" ? sha : main) : "",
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
      if (path === "/health") return Response.json({ release: sha });
      if (path === "/flux/delivery.js") return new Response("export {}", { headers: { "content-type": "text/javascript" } });
      if (path === "/generate-image") return new Response("Image Generator");
      return new Response(fail && path === "/tools" ? "" : '<a href="/generate-image">');
    },
  };
  const result = publishRelease(sha, "live-test", io);
  if (fail) {
    await assert.rejects(result, new RegExp("Missing desktop beta on /tools[^]*wrangler rollback " + ids[1]));
    assert.ok(!steps.includes("push"));
  } else {
    await result;
    assert.deepEqual(steps.slice(0, 8), ["deploy", "/health", "/", "/tools", "/generate-image", "/flux/delivery.js", "tests/mcp-smoke.mjs", "push"]);
  }
});

test("a rollback names a version with the beta off, never a beta or the failed attempt itself", () => {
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
  const advice = rollbackCommand(sha, null);
  assert.doesNotMatch(advice, /wrangler rollback/);
  assert.match(advice, /Never roll back without a version ID/);
});

test("a beta with nothing safe to return to is not deployed, and an ordinary release still is", async () => {
  for (const fluxBeta of [true, false]) {
    const steps = [];
    const result = publishRelease(sha, "live-test", {
      fluxBeta, wrangler: "wrangler", site: "https://example.com", published() {}, log() {}, recordPublished() {},
      read: cloudflare([{ id: ids[0], beta: "1" }]),
      git: (cmd, ref) => cmd === "rev-parse" && ref === "HEAD" ? sha : cmd === "status" ? "" : "b".repeat(40),
      run: (...args) => { steps.push(args[1]); throw Error("stop here"); },
    });
    if (fluxBeta) await assert.rejects(result, /Nothing was deployed/);
    else await assert.rejects(result, error => /Never roll back without a version ID/.test(error.message) && !/wrangler rollback/.test(error.message));
    assert.deepEqual(steps, fluxBeta ? [] : ["deploy"]);
  }
});
