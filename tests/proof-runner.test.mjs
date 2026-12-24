import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { main } from "../scripts/proof/run.mjs";
import { validateProof, verdict, check } from "../scripts/proof/contract.mjs";

function setup(files) {
  const base = mkdtempSync(join(os.tmpdir(), "td-proof-test-"));
  const proofDir = join(base, "proofs");
  mkdirSync(proofDir);
  for (const [name, body] of Object.entries(files)) writeFileSync(join(proofDir, name), body);
  process.env.TOOLDRAWER_LOOP_HOME = join(base, "home");
  return { base, proofDir, outBase: join(base, "out") };
}

const quiet = () => {};
const passing = `export const proof = { id: "always", title: "Always passes", mutations: [
  { id: "env-break", describe: "Breaks through env", env: { BREAK_IT: "1" } }],
  async run(ctx) { return { checks: [{ name: "value", pass: ctx.env.BREAK_IT !== "1", expected: 1, observed: ctx.env.BREAK_IT ? 0 : 1 }] }; } };`;
const blind = `export const proof = { id: "blind", title: "Ignores its mutation", mutations: [
  { id: "env-break", describe: "Breaks through env", env: { BREAK_IT: "1" } }],
  async run() { return { checks: [{ name: "value", pass: true, expected: 1, observed: 1 }] }; } };`;

test("verdict needs at least one check and every check passing", () => {
  assert.equal(verdict({ checks: [] }), "fail");
  assert.equal(verdict({}), "fail");
  assert.equal(verdict({ checks: [check("a", true, 1, 1)] }), "pass");
  assert.equal(verdict({ checks: [check("a", true, 1, 1), check("b", false, 1, 0)] }), "fail");
});

test("validateProof rejects bad shapes", () => {
  assert.throws(() => validateProof({ id: "Bad Id", title: "x", run() {} }));
  assert.throws(() => validateProof({ id: "ok", title: "x", run() {}, needs: ["moon"] }));
  assert.throws(() => validateProof({ id: "ok", title: "x", run() {}, mutations: [{ id: "m", describe: "d", patch: [{ file: "a", find: "x", replace: "x" }] }] }));
  assert.ok(validateProof({ id: "ok", title: "x", run() {} }));
});

test("a passing proof exits 0, writes a dated report and a copy in the loop home", async () => {
  const { proofDir, outBase, base } = setup({ "always.mjs": passing });
  assert.equal(await main([], { log: quiet, proofDir, outBase }), 0);
  const [stamp] = readdirSync(outBase);
  const report = JSON.parse(readFileSync(join(outBase, stamp, "report.json"), "utf8"));
  assert.equal(report.verdict, "pass");
  assert.equal(report.proofs[0].checks[0].observed, "1");
  assert.ok(readFileSync(join(base, "home", "proofs", stamp + ".json"), "utf8").includes('"verdict": "pass"'));
});

test("--mutate exits 0 only when every mutation makes its proof fail", async () => {
  let s = setup({ "always.mjs": passing });
  assert.equal(await main(["--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 0);
  s = setup({ "blind.mjs": blind });
  assert.equal(await main(["--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 1);
  const [stamp] = readdirSync(s.outBase);
  const report = JSON.parse(readFileSync(join(s.outBase, stamp, "report.json"), "utf8"));
  assert.equal(report.proofs[0].mutations[0].caught, false);
});

test("a throwing proof fails and unknown ids are bad input", async () => {
  const s = setup({ "boom.mjs": `export const proof = { id: "boom", title: "Throws", async run() { throw Error("no phone"); } };` });
  assert.equal(await main([], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 1);
  assert.equal(await main(["--only", "nope"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 2);
});

test("the proof page shows each proof's newest run, its real values and mutation results", async () => {
  const { summarize, render, loadReports } = await import("../scripts/proof/page.mjs");
  const s = setup({ "always.mjs": passing });
  await main(["--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase });
  const reports = loadReports(join(s.base, "home", "proofs"));
  assert.equal(reports.length, 1);
  const sum = summarize(reports);
  assert.equal(sum[0].last.verdict, "pass");
  assert.equal(sum[0].mutate.mutations[0].caught, true);
  const html = render(sum, { manual: [{ title: "Owner <check>", date: "2026-12-18", result: "pass", detail: "ok" }] });
  assert.match(html, /All 1 proofs pass/);
  assert.match(html, /Owner &lt;check&gt;/);
  assert.match(html, /Caught/);
});

// ---- Runs on other hosts (scripts/proof/remote.mjs) ----

test("host labels are short and never carry a user name", async () => {
  const { hostLabel, parseRemote } = await import("../scripts/proof/remote.mjs");
  assert.equal(hostLabel("m1mac"), "m1mac");
  assert.equal(hostLabel("Lab-Mac.example.ts.net"), "lab-mac");
  assert.equal(hostLabel("local"), "local");
  assert.throws(() => hostLabel("someone@m1mac"));
  assert.throws(() => hostLabel("-oProxyCommand=x"));
  assert.throws(() => parseRemote(["--host", "m1mac", "--list"]), /unsupported/);
  assert.throws(() => parseRemote(["--host", "lab.a,lab.b"]), /share the label/);
  assert.deepEqual(parseRemote(["--host", "m1mac,omarchy", "--mutate-only", "--only", "a"]).pass, ["--mutate-only"]);
  assert.deepEqual(parseRemote(["--host=m1mac", "--only=a,b", "--timeout-min=5"]), { hosts: ["m1mac"], only: ["a", "b"], skip: [], pass: ["--timeout-min", "5"] });
});

test("--host refuses proofs that need the phone or the Keychain, before connecting", async () => {
  const s = setup({ "phone.mjs": `export const proof = { id: "phone", title: "Phone", needs: ["iphone"], async run() { return { checks: [] }; } };`,
    "secret.mjs": `export const proof = { id: "secret", title: "Keychain", needs: ["keychain"], async run() { return { checks: [] }; } };` });
  const said = [];
  assert.equal(await main(["--host", "m1mac", "--only", "phone,secret"], { log: m => said.push(m), proofDir: s.proofDir, outBase: s.outBase }), 2);
  assert.match(said.join("\n"), /phone \(needs iphone\); secret \(needs keychain\)/);
});

test("a run on a fleet host records its label and refuses local-only proofs there too", async () => {
  const s = setup({ "always.mjs": passing, "phone.mjs": `export const proof = { id: "phone", title: "Phone", needs: ["iphone"], async run() { return { checks: [] }; } };` });
  process.env.TOOLDRAWER_PROOF_HOST = "m1mac";
  try {
    assert.equal(await main(["--only", "phone"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 2);
    assert.equal(await main(["--only", "always"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase }), 0);
  } finally { delete process.env.TOOLDRAWER_PROOF_HOST; }
  const [stamp] = readdirSync(s.outBase);
  const report = JSON.parse(readFileSync(join(s.outBase, stamp, "report.json"), "utf8"));
  assert.equal(report.host, "m1mac");
  assert.equal(typeof report.machine.os, "string");
  const local = setup({ "always.mjs": passing });
  await main([], { log: quiet, proofDir: local.proofDir, outBase: local.outBase });
  assert.equal(JSON.parse(readFileSync(join(local.outBase, readdirSync(local.outBase)[0], "report.json"), "utf8")).host, "local");
});

test("SSH failures are named", async () => {
  const { sshReason } = await import("../scripts/proof/remote.mjs");
  assert.equal(sshReason('tailscale: tailnet policy does not permit you to SSH as user "x"', 255), "SSH denied by tailnet policy");
  assert.equal(sshReason("ssh: connect to host qa port 22: Connection refused", 255), "SSH connection refused (port 22)");
  assert.equal(sshReason("proof-host: bun is missing from PATH\n", 3), "bun is missing from PATH");
});

test("the host script unpacks, commits, runs a patch mutation in a scratch worktree and prints the report", async t => {
  const { hostScript } = await import("../scripts/proof/remote.mjs");
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { cpSync, readFileSync: rf } = await import("node:fs");
  const { createHash } = await import("node:crypto");
  const base = mkdtempSync(join(os.tmpdir(), "td-proof-host-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const src = join(base, "src");
  cpSync(join(import.meta.dirname, "../scripts/proof"), join(src, "scripts/proof"), { recursive: true, filter: p => !p.includes("/proofs/") || p.endsWith("/proofs") });
  for (const file of ["args", "loop/slots", "loop/history", "loop/contracts"]) cpSync(join(import.meta.dirname, `../scripts/${file}.mjs`), join(src, `scripts/${file}.mjs`));
  writeFileSync(join(src, "feature.txt"), "works\n");
  writeFileSync(join(src, "scripts/proof/proofs/feature.mjs"), `import { readFileSync } from "node:fs";
import { join } from "node:path";
export const proof = { id: "feature", title: "Feature file says works", needs: [],
  mutations: [{ id: "broken", describe: "The feature says broken", patch: [{ file: "feature.txt", find: "works", replace: "broken" }] }],
  async run(ctx) { const v = readFileSync(join(ctx.root, "feature.txt"), "utf8").trim(); return { checks: [{ name: "feature", pass: v === "works", expected: "works", observed: v }] }; } };\n`);
  writeFileSync(join(src, "package.json"), "{}\n");
  writeFileSync(join(src, "package-lock.json"), "{}\n");
  const archive = join(base, "in.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", src, "."]);
  const sha = createHash("sha256").update(rf(archive)).digest("hex");
  mkdirSync(join(base, "mods"));
  const script = hostScript({ id: "t1", sha, label: "m1mac", args: ["--only", "feature", "--mutate"], base: join(base, "host"), modules: join(base, "mods"), slotHome: base });
  const r = spawnSync("sh", ["-c", script], { input: rf(archive), encoding: "utf8", env: { ...process.env, TOOLDRAWER_LOOP_HOME: join(base, "unused") } });
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.host, "m1mac");
  assert.equal(report.proofs[0].verdict, "pass");
  assert.equal(report.proofs[0].mutations[0].caught, true);
  assert.equal(readdirSync(join(base, "host")).filter(f => f.startsWith("proof-")).length, 0, "a passing run folder is removed");
  // A bad digest stops before anything runs.
  const bad = spawnSync("sh", ["-c", hostScript({ id: "t2", sha: "0".repeat(64), label: "m1mac", args: ["--only", "feature"], base: join(base, "host"), modules: join(base, "mods") })], { input: rf(archive), encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout, "");
  assert.match(bad.stderr, /digest mismatch/);
});

test("the proof page shows where each run happened and reads reports without a host", async t => {
  const { summarize, render, loadReports } = await import("../scripts/proof/page.mjs");
  const dir = mkdtempSync(join(os.tmpdir(), "td-proof-page-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const row = verdict => ({ id: "f", title: "F", needs: [], verdict, checks: [{ name: "c", pass: verdict === "pass", expected: "1", observed: verdict === "pass" ? "1" : "0" }], evidence: {}, ms: 1000, mutations: [] });
  writeFileSync(join(dir, "2026-12-18T100000Z.json"), JSON.stringify({ v: 1, stamp: "2026-12-18T100000Z", started_at: "2026-12-18T10:00:00Z", commit: "a".repeat(40), proofs: [row("fail")] }));
  writeFileSync(join(dir, "2026-12-18T110000Z-m1mac.json"), JSON.stringify({ v: 1, stamp: "2026-12-18T110000Z", host: "m1mac", started_at: "2026-12-18T11:00:00Z", commit: "b".repeat(40),
    proofs: [{ ...row("pass"), mutations: [{ id: "m", describe: "Breaks it", caught: true }] }] }));
  const reports = loadReports(dir);
  assert.equal(reports.length, 2);
  const [s] = summarize(reports);
  assert.equal(s.last.host, "m1mac");
  assert.deepEqual(Object.keys(s.hosts).sort(), ["local", "m1mac"]);
  assert.equal(s.hosts.local.verdict, "fail");
  const html = render([s], { generatedAt: "2026-12-18T12:00:00Z" });
  assert.match(html, /on m1mac at commit/);
  assert.match(html, /<b>this Mac<\/b>: <span class="lamp bad">Fail/);
  assert.match(html, /<b>m1mac<\/b>: <span class="lamp ok">Pass.*mutations caught/);
});

test("the guide's table lists every proof and no other", () => {
  const guide = readFileSync(new URL("../docs/proofs.md", import.meta.url), "utf8");
  const listed = [...guide.split("| Proof | Needs |")[1].split("\n\n")[0].matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map(m => m[1]);
  const proofs = readdirSync(new URL("../scripts/proof/proofs/", import.meta.url)).filter(f => f.endsWith(".mjs")).map(f => f.slice(0, -4));
  assert.deepEqual(listed.sort(), proofs.sort());
});
