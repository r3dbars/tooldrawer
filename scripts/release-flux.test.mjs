// Offline release wiring checks. Run with node --test scripts/release-flux.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { fluxBetaAssets, fluxBetaEnabled, fluxCompactEnabled } from "./build-cache.mjs";
import { checkFluxBeta, parseReleaseArgs, publishRelease, releaseMode } from "./release.mjs";

const sha = "a".repeat(40);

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
    fluxBeta: true, wrangler: "wrangler", site: "https://example.com", published() {}, log() {}, recordPublished() {},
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
    await assert.rejects(result, /Missing desktop beta on \/tools[\s\S]*wrangler rollback/);
    assert.ok(!steps.includes("push"));
  } else {
    await result;
    assert.deepEqual(steps.slice(0, 8), ["deploy", "/health", "/", "/tools", "/generate-image", "/flux/delivery.js", "tests/mcp-smoke.mjs", "push"]);
  }
});
