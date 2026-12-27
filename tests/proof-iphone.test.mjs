import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { runInNewContext } from "node:vm";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import worker from "../src/worker/index.js";
import { APP_BUILD, JS_VERSION } from "../src/worker/html.generated.js";
import { publicAssets } from "./build-output.mjs";
import { bindPhone, privateOrigin, verifyBuild } from "../scripts/iphone-target.mjs";
import { coverage, requireDevice, validateReceipt } from "../scripts/proof-iphone.mjs";
import { newQaRun, qaRunUrl } from "../scripts/loop/qa-run.mjs";
import { auditMark, openTool } from "../scripts/qa-iphone-six.mjs";
import { openVoice } from "../scripts/qa-iphone-retry.mjs";
import { ORIGIN } from "../scripts/iphone-safari.mjs";

const run = newQaRun();
const target = { origin: "https://qa.example.ts.net", sha: "a".repeat(40), app: APP_BUILD, js: JS_VERSION };

test("private preflight refuses missing devices, production, Funnel and unconfigured previews", () => {
  assert.throws(() => requireDevice({}), /QA_IPHONE_UDID/);
  assert.throws(() => requireDevice({ QA_IPHONE_UDID: "test", IPHONE_SIX_ONLY: "voice" }), /overrides/);
  const host = "qa.example.ts.net:443";
  const config = { Web: { [host]: { Handlers: { "/": { Proxy: "http://127.0.0.1:8787" } } } } };
  assert.equal(privateOrigin(target.origin, config), target.origin);
  for (const url of [ORIGIN, "https://example.com", target.origin + "/voice", "https://other.example.ts.net"])
    assert.throws(() => privateOrigin(url, config));
  assert.throws(() => privateOrigin(target.origin, { ...config, AllowFunnel: { [host]: true } }));
});

test("loopback Worker and built tools.js agree, reject wrong SHA, stale assets and redirects", async t => {
  const requests = [];
  const env = { RELEASE_SHA: target.sha, ASSETS: publicAssets };
  const server = createServer(async (req, res) => {
    requests.push(req);
    if (env.redirect) return res.writeHead(302, { location: "/other" }).end();
    const response = await worker.fetch(new Request("http://127.0.0.1" + req.url), env, { waitUntil() {} });
    res.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const local = { ...target, origin: "http://127.0.0.1:" + server.address().port };
  assert.equal(await verifyBuild(local, run), target.sha);
  await assert.rejects(verifyBuild({ ...local, app: "old" }, run), /Wrong candidate build/);
  await assert.rejects(verifyBuild({ ...local, js: "old" }, run), /Wrong candidate script/);
  env.APP_METRICS = "on";
  await assert.rejects(verifyBuild(local, run), /Disable preview metrics/);
  env.APP_METRICS = "off";
  env.RELEASE_SHA = "b".repeat(40);
  await assert.rejects(verifyBuild(local, run), /Wrong candidate build/);
  env.redirect = true;
  await assert.rejects(verifyBuild(local, run));
  for (const req of requests) {
    assert.equal(req.headers["x-tooldrawer-probe"], "audit");
    assert.equal(req.headers["x-tooldrawer-qa-run"], run);
    assert(req.url.includes("td_probe=audit") && req.url.includes("td_qa_run=" + run));
    assert(!req.url.startsWith("/other"));
  }
});

test("simulated Safari opens all candidate pages and rejects mixed scripts, redirects and simulators", async () => {
  let href, resources = [];
  const s = {
    capabilities: { platformName: "iOS", "safari:useSimulator": false, "safari:deviceType": "iPhone" },
    async navigate(url) { href = url; }, async until() {}, async js() { return href; },
    async jsAsync(script, args) {
      const html = await (await worker.fetch(new Request(href), {}, { waitUntil() {} })).text();
      const src = html.match(/<script type="module" src="([^"]+)"/)?.[1];
      return new Promise(done => runInNewContext(script, {
        arguments: args, done, location: new URL(href), URL,
        sessionStorage: { getItem: k => k === "td-probe" ? "audit" : run },
        fetch: async () => Response.json({ release: target.sha, app_build: target.app }),
        document: { querySelector: () => ({ src: target.origin + src }) },
        performance: { getEntriesByType: () => resources },
      }));
    },
  };
  assert.throws(() => bindPhone({ capabilities: { "safari:useSimulator": true } }, target, run));
  bindPhone(s, target, run);
  for (const tool of Object.keys(coverage)) {
    await openTool(s, tool, run);
    assert.equal(href, qaRunUrl(target.origin + "/" + tool, run));
  }
  resources = [{ name: ORIGIN + "/chunk-old.js" }];
  await assert.rejects(openTool(s, "voice", run), /Mixed origin/);
  await assert.rejects(s.navigate(qaRunUrl(ORIGIN + "/voice", run)));
  await assert.rejects(s.navigate(target.origin + "/voice"));
  s.js = async () => ORIGIN;
  await assert.rejects(openTool(s, "voice", run), /redirect/);
  const prod = { async navigate(url) { href = url; }, async until() {}, async js() {} };
  await openTool(prod, "voice", run);
  assert.equal(href, qaRunUrl(ORIGIN + "/voice", run));
});

test("every sample, four files and one retry require saved bytes and audit capture", t => {
  const dir = mkdtempSync(join(tmpdir(), "phone-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const receipt = { private_candidate: target, origin: target.origin, release_before: target.sha, release_after: target.sha,
    audit: { marked: true, iphone: true }, device: { physical: true, kind: "iPhone" }, qa_run: run, tools: {} };
  const samples = Object.keys(coverage);
  for (const id of ["voice", "transcribe", "cutout", "clean-audio", "upscale", "edit-video", "add-captions", "reframe-video", "find-moments",
    "identify-speakers", "remove-music"]) assert.ok(samples.includes(id), id);
  for (const [kind, count] of Object.entries({ sample: samples.length, file: 4, retry: 1 })) {
    const tools = Object.keys(coverage).filter(tool => coverage[tool][kind]);
    assert.equal(tools.length, count);
    for (const tool of tools) {
      const row = kind === "retry" ? receipt : (receipt.tools[tool] = {});
      row.file = join(dir, kind + tool);
      row.reports = { unmarked: 0 };
      writeFileSync(row.file, "fixture");
    }
    const check = () => validateReceipt(receipt, target, run, kind, dir);
    check();
    receipt.release_after = "b".repeat(40);
    assert.throws(check, /Mixed/);
    receipt.release_after = target.sha;
    const row = kind === "retry" ? receipt : receipt.tools[tools.at(-1)];
    row.reports.unmarked = 1;
    assert.throws(check, /unmarked/);
    row.reports.unmarked = 0;
    writeFileSync(row.file, "");
    assert.throws(check, /Missing output/);
    delete row.file;
    assert.throws(check, /Missing output/);
  }
});

test("retry writes the private Worker shell without branch or production substitution", async () => {
  const path = "/voice?td_probe=audit&td_qa_run=" + run;
  const shell = await (await worker.fetch(new Request(target.origin + path), {}, { waitUntil() {} })).text();
  let written;
  const s = {
    target,
    async navigate(url) { assert.equal(url, qaRunUrl(target.origin + "/robots.txt", run)); },
    async jsAsync(script, args) { assert.deepEqual(args, [path]); return shell; },
    async js(script, args) { if (script.includes("document.write")) written = args; return true; },
  };
  const result = await openVoice(s, run, null, "tap");
  assert.equal(result.released_js, JS_VERSION);
  assert.deepEqual(written, [shell, path]);
  await assert.rejects(openVoice(s, run, { jsVersion: JS_VERSION }, "tap"), /Unexpected candidate/);
  s.target = { ...target, js: "old" };
  await assert.rejects(openVoice(s, run, null, "tap"), /Unexpected candidate/);
});

test("all private measurements use the existing judges and fail without results", async t => {
  const root = mkdtempSync(join(tmpdir(), "private-measure-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "packages/tooldrawer/node_modules/onnxruntime-node"), { recursive: true });
  mkdirSync(join(root, "src/tools"), { recursive: true });
  writeFileSync(join(root, "src/tools/model-files.json"), "{}");
  for (const id of ["iphone-six", "iphone-files", "ios-retry-device"]) {
    const { proof } = await import("../scripts/proof/proofs/" + id + ".mjs");
    assert(proof.needs.includes("production"));
    const result = await proof.run({
      root, outDir: root, candidate: target, env: { QA_IPHONE_UDID: "test" },
      measure: async () => ({
        private_candidate: target, origin: target.origin, release_before: target.sha, release_after: target.sha,
        tools: {}, code: "candidate", injected: { hooks_kept: true, released_js: target.js },
        page: { production_code_requests: [] }, reports: { unmarked: 0 },
        device: { physical: true, kind: "iPhone" }, audit: { marked: true, iphone: true },
      }),
    });
    assert(result.checks.some(c => c.name === "private candidate unchanged" && c.pass));
    assert(!result.checks.some(c => c.name.includes("production release")));
    assert(result.checks.some(c => !c.infra && !c.pass), id);
  }
});

test("private audit setup uses the canonical support URL and requires both touch and the audit mark", async () => {
  let href;
  const state = { marked: true, iphone: true };
  const session = { target, async navigate(url) { href = url; }, async until() {}, async js() { return state; } };
  await auditMark(session, run, false);
  assert.equal(href, qaRunUrl(target.origin + "/support", run));
  state.iphone = false;
  await assert.rejects(auditMark(session, run, false));
  state.iphone = true;
  state.marked = false;
  await assert.rejects(auditMark(session, run, false));
});
