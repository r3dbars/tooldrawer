// Manual acceptance. The MCP smoke test cannot tell whether a chat client opened the panel.
import { createInterface } from "node:readline/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { HOSTED_MCP_URL, LIBRARY_PROMPT, firstRun } from "../src/connectors.js";

const site = new URL(HOSTED_MCP_URL).origin;
const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const get = path => fetch(site + path, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000) });
async function checkRelease() {
  const response = await get("/health");
  if (!response.ok || (await response.json()).release !== sha)
    throw Error("The live site does not match this commit. No host result recorded.");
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
  if (process.argv.length !== 2 || !process.stdin.isTTY) throw Error("Run npm run verify:connectors in a terminal with both signed-in clients available.");
  await checkRelease();
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const results = [];
  try {
    for (const host of ["Claude", "ChatGPT"]) {
      console.log("\nUse a fresh, authorized " + host + " connection from " + site + "/#add-" + host.toLowerCase());
      console.log("In a new chat, select ToolDrawer and send this prompt.\n" + LIBRARY_PROMPT);
      const library = await terminal.question("Did open_tool show a searchable drawer inline? Type yes to continue. ");
      if (library.trim().toLowerCase() !== "yes") throw Error(host + " library unverified. Check the installed server and refresh its tools.");
      console.log(firstRun(host.toLowerCase()));
      const answer = await terminal.question("Did transcribe_audio open inline after installation? Type yes to continue. ");
      if (answer.trim().toLowerCase() !== "yes") throw Error(host + " installation or inline panel unverified.");
      const sample = await terminal.question("Paste the built-in sample transcript on one line. Do not paste private text. ");
      if (!/my fellow americans\b.*\byour country/i.test(sample)) throw Error(host + " sample transcript did not match.");
      const repeat = await terminal.question("Open Transcribe in a second chat and copy the sample result. Did both work? Type yes. ");
      if (repeat.trim().toLowerCase() !== "yes") throw Error(host + " repeat use unverified.");
      results.push({ host, checkedAt: new Date().toISOString(), library: true, inline: true, sampleMatched: true, repeatCopy: true });
    }
    await checkRelease();
    await mkdir("dist", { recursive: true });
    const path = "dist/connector-acceptance-" + sha + ".json";
    await writeFile(path, JSON.stringify({ sha, site, method: "manual", results }, null, 2) + "\n");
    console.log("Recorded both manual host checks in " + path);
  } finally {
    terminal.close();
  }
}
verify().catch(error => { console.error(error.message); process.exitCode = 1; });
