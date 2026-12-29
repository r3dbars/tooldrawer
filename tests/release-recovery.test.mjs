import assert from "node:assert/strict";
import test from "node:test";
import { publishRelease, requirePublishedPackage } from "../scripts/release.mjs";
import { cloudflare, tagReceipt } from "./helpers.mjs";

const candidate = "a".repeat(40), prior = "b".repeat(40);
const tag = "live-20260101-aaaaaaa";
const good = "11111111-1111-4111-8111-111111111111";
const history = [
  { id: "22222222-2222-4222-8222-222222222222", sha: candidate, beta: "0" },
  { id: "33333333-3333-4333-8333-333333333333", split: true },
  { id: "44444444-4444-4444-8444-444444444444", beta: "1" },
  { id: good, sha: prior, beta: "0" },
];

// Exercise the actual release sequence with every external operation replaced.
// A lost reply can follow a successful write. Track observed state separately.
function drill(t, { fail, health = candidate, read = cloudflare(history), fluxBeta = false } = {}) {
  for (const key of ["TOOLDRAWER_DEPLOY", "TOOLDRAWER_FLUX_DEV", "TOOLDRAWER_FLUX_BETA", "QA_RUN"]) {
    const saved = process.env[key];
    t.after(() => {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    });
  }
  const steps = [], records = [];
  let main = prior, remoteTag, localTag, worker = prior;
  const commands = new Map([
    ["mock-worker deploy", "deploy"],
    ["node tests/mcp-smoke.mjs", "smoke"],
    ["git push origin " + candidate + ":refs/heads/main", "main"],
    ["git tag -a " + tag + " " + candidate, "tag"],
    ["git push --no-follow-tags origin refs/tags/" + tag, "tag push"],
  ]);
  const result = publishRelease(candidate, tag, {
    fluxBeta, read, site: "https://example.com", wrangler: "mock-worker",
    published: () => requirePublishedPackage("tooldrawer@1.2.3", () => fail === "npm" ? "1.2.2" : "1.2.3"),
    git: (...args) => {
      const receipt = tagReceipt(args[0], args[1], args[2], candidate, { main });
      if (receipt) return args[0] === "ls-remote" && !remoteTag ? main + "\trefs/heads/main" : receipt;
      switch (args.join(" ")) {
        case "remote get-url --all origin":
        case "remote get-url --push --all origin": return "https://github.com/r3dbars/tooldrawer-dev.git";
        case "ls-remote origin refs/heads/main":
          if (fail === "main unreadable" && steps.includes("main")) throw Error("private-marker");
          return main + "\trefs/heads/main";
        case "rev-parse origin/main": return prior;
        case "rev-parse HEAD": return candidate;
        case "status --porcelain": return "";
        default: throw Error("Unexpected git read");
      }
    },
    run: (...args) => {
      const command = args.join(" ");
      const step = [...commands].find(([prefix]) => command === prefix || command.startsWith(prefix + " "))?.[1];
      steps.push(step);
      assert.ok(step, "Unexpected command");
      if (step === "deploy" && fail !== "deploy") worker = candidate;
      if (step === "deploy" && fail === "deploy reply") throw Error("Command failed: wrangler deploy private-marker");
      if (step === "main" && fail !== "main rejected") main = candidate;
      if (step === "smoke" && fail === "main moved") main = "c".repeat(40);
      if (step === "main" && fail?.startsWith("main"))
        throw Error("Command failed: git push private-marker");
      if (step === "tag push" && fail === "lost reply") {
        remoteTag = localTag;
        throw Error("lost reply");
      }
      if (step === fail) throw Error("failed " + step);
      if (step === "tag") localTag = candidate;
      if (step === "tag push") remoteTag = localTag;
    },
    fetch: async (url, options) => {
      steps.push([url, options.headers["X-ToolDrawer-Probe"]]);
      return Response.json({ ok: true, release: health });
    },
    delay: async () => {}, log() {}, recordPublished(sha) {
      records.push(sha);
      if (fail === "record") throw Error("private-marker");
    },
  });
  return { result, steps, records, refs: () => [main, localTag, remoteTag], worker: () => worker };
}

const probe = ["https://example.com/health", "audit"];
for (const [name, options, expected, reason] of [
  ["npm mismatch", { fail: "npm" }, [], /found version 1\.2\.2/],
  ["deploy error", { fail: "deploy" }, ["deploy"], /Last health SHA: unknown/],
  ["lost deploy reply", { fail: "deploy reply" }, ["deploy"], /may have changed/],
  ["wrong health SHA", { health: prior }, ["deploy", ...Array(10).fill(probe)], /could not be verified/],
  ["broken website smoke", { fail: "smoke" }, ["deploy", probe, "smoke"], /MCP smoke check failed/],
]) test(name + " stops before main and tags", async t => {
  const run = drill(t, options);
  await assert.rejects(run.result, error => {
    assert.match(error.message, reason);
    if (expected.length) assert.match(error.message, /release-recovery/);
    if (options.health) assert.ok(error.message.includes("Last health SHA: " + prior));
    assert.doesNotMatch(error.message, /wrangler (deploy|rollback)|Production now serves|private-marker/);
    return true;
  });
  assert.deepEqual(run.steps, expected);
  assert.equal(run.worker(), ["npm", "deploy"].includes(options.fail) ? prior : candidate);
  assert.deepEqual(run.refs(), [prior, undefined, undefined]);
  assert.deepEqual(run.records, []);
});

for (const [name, read] of [
  ["no eligible version", cloudflare(history.slice(0, -1))],
  ["missing annotation", (...args) => {
    const data = JSON.parse(cloudflare([{ id: good }])(...args));
    delete data.annotations;
    return JSON.stringify(data);
  }],
  ["incomplete traffic", (...args) => cloudflare([{ id: good }])(...args).replace('"percentage":100', '"percentage":50')],
  ["split traffic", cloudflare([{ id: good, split: true }])],
  ["invalid ID", cloudflare([{ id: "--other" }])],
  ["unreadable version", (...args) => args[0] === "versions" ? "{" : cloudflare(history)(...args)],
]) test(name + " blocks beta and suppresses ordinary rollback advice", async t => {
  const beta = drill(t, { read, fluxBeta: true });
  await assert.rejects(beta.result, /Nothing was deployed/);
  assert.deepEqual(beta.steps, []);
  const ordinary = drill(t, { read, fail: "smoke" });
  await assert.rejects(ordinary.result, error => {
    assert.match(error.message, /release-recovery/);
    assert.doesNotMatch(error.message, /wrangler rollback/);
    return true;
  });
  assert.deepEqual(ordinary.steps, ["deploy", probe, "smoke"]);
});

test("an uncertain deployment record stops before Git writes", async t => {
  const run = drill(t, { fail: "record" });
  await assert.rejects(run.result, error => {
    assert.match(error.message, /record could not be confirmed.*release-recovery/s);
    assert.doesNotMatch(error.message, /record saved|private-marker/);
    return true;
  });
  assert.deepEqual(run.steps, ["deploy", probe, "smoke", probe]);
  assert.deepEqual(run.records, [candidate]);
  assert.deepEqual(run.refs(), [prior, undefined, undefined]);
});

test("a change to private main during smoke stops before the push", async t => {
  const run = drill(t, { fail: "main moved" });
  await assert.rejects(run.result, /main changed during smoke checks.*record saved.*release-recovery/s);
  assert.deepEqual(run.steps, ["deploy", probe, "smoke", probe]);
  assert.deepEqual(run.refs(), ["c".repeat(40), undefined, undefined]);
  assert.deepEqual(run.records, [candidate]);
});

test("an unreadable private main after a lost reply keeps the write uncertain", async t => {
  const run = drill(t, { fail: "main unreadable" });
  await assert.rejects(run.result, error => {
    assert.match(error.message, /Main push reply uncertain.*unreadable.*release-recovery/s);
    assert.doesNotMatch(error.message, /git push|private-marker|Remote main observed/);
    return true;
  });
  assert.deepEqual(run.steps, ["deploy", probe, "smoke", probe, "main"]);
  assert.deepEqual(run.refs(), [candidate, undefined, undefined]);
  assert.deepEqual(run.records, [candidate]);
});

for (const fail of ["main", "main rejected", "tag", "tag push", "lost reply"]) {
  test(fail + " failure after site verification stops without repeating a write", async t => {
    const run = drill(t, { fail });
    const pushed = fail === "tag push" || fail === "lost reply";
    if (fail === "lost reply") await run.result;
    else await assert.rejects(run.result, error => {
      assert.doesNotMatch(error.message, /git push|wrangler rollback|private-marker/);
      assert.match(error.message, /record saved.*release-recovery/is);
      if (fail.startsWith("main")) assert.ok(error.message.includes("Remote main observed at " + run.refs()[0]));
      else assert.match(error.message, fail === "tag" ? /Local tag creation/ : /Remote tag is missing/);
      return true;
    });
    const sequence = ["deploy", probe, "smoke", probe, "main", "tag", "tag push"];
    assert.deepEqual(run.steps, sequence.slice(0, pushed ? sequence.length : fail === "tag" ? 6 : 5));
    assert.deepEqual(run.refs(), [fail === "main rejected" ? prior : candidate, pushed ? candidate : undefined,
      fail === "lost reply" ? candidate : undefined]);
    assert.deepEqual(run.records, [candidate]);
  });
}
