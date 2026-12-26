// Manual acceptance. The MCP smoke test cannot tell whether a chat client opened the panel.
//
//   npm run verify:connectors -- --status      latest manual results for this checkout
//   npm run verify:connectors -- <claude|chatgpt|grokbot> <web|mac|windows|iphone>   ask, then save one
//   npm run verify:connectors -- --challenge   compare the live OpenAI challenge with OPENAI_APPS_CHALLENGE
import { guardArgs } from "./args.mjs";
import { AUDIT_MCP_URL, METHOD, live, toolOutcome, clients, surfaces, interview, outcome, latest, target } from "./connector-acceptance.mjs";
import { createInterface } from "node:readline/promises";
import { mkdir, writeFile, readdir, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { HOSTED_MCP_URL } from "../src/connectors.js";

guardArgs("verify:connectors", import.meta);
const site = new URL(HOSTED_MCP_URL).origin;
const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const get = path => fetch(site + path, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000) });
async function checkRelease() {
  const response = await get("/health");
  if (!response.ok || (await response.json()).release !== sha)
    throw Error("The live site does not match this commit. No host result recorded.");
}

function summary(record) {
  return live.map(({ id }) => id + "=" + toolOutcome(record, id)).join(" ");
}

async function verify() {
  if (process.argv[2] === "--challenge") {
    const expected = process.env.OPENAI_APPS_CHALLENGE;
    if (!expected?.trim()) throw Error("Supply the current portal challenge in OPENAI_APPS_CHALLENGE.");
    const res = await get("/.well-known/openai-apps-challenge");
    if (res.status !== 200 || !/^text\/plain\b/i.test(res.headers.get("content-type")) || await res.text() !== expected)
      throw Error("OpenAI verification needs a plain-text 200 with the exact current challenge.");
    console.log("The public challenge matches the supplied value.");
    return;
  }
  const dir = "dist/connector-acceptance";
  const [client, surface, ...rest] = process.argv.slice(2);
  if (!client || (client === "--status" && !surface)) {
    const files = await readdir(dir).catch(e => { if (e.code === "ENOENT") return []; throw e; });
    const records = await Promise.all(files.filter(f => f.endsWith(".json")).map(async f =>
      JSON.parse(await readFile(dir + "/" + f, "utf8"))));
    console.log("Manual results for checkout " + sha);
    for (const name of Object.keys(clients)) for (const device of surfaces) {
      const r = latest(records, sha, name, device);
      console.log(name, device, r ? [outcome(r), r.checkedAt, r.version || "", summary(r)].join(" ") : "pending");
    }
    console.log("Required tools (" + live.length + "): " + live.map(t => t.id).join(", "));
    console.log("Run npm run verify:connectors -- <claude|chatgpt|grokbot> <web|mac|windows|iphone>");
    return;
  }
  target(client, surface);
  if (rest.length || !process.stdin.isTTY) throw Error("Run with one client and one surface in an interactive terminal.");
  await checkRelease();
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const result = await interview(client, surface, q => terminal.question(q), async path => {
      try { return await readFile(path); }
      catch { console.error("Cannot read this export. File evidence missing."); }
    });
    await checkRelease();
    const record = { ...result, sha, method: METHOD, endpoint: AUDIT_MCP_URL, checkedAt: new Date().toISOString() };
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = dir + "/" + client + "-" + surface + "-" + crypto.randomUUID() + ".json";
    await writeFile(path, JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log(outcome(record), path);
    console.log(summary(record));
    if (outcome(record) !== "passed") process.exitCode = 1;
  } finally {
    terminal.close();
  }
}
verify().catch(error => { console.error(error.message); process.exitCode = 1; });
