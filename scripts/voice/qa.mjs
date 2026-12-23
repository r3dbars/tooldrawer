// Local browser sweep only. The signed-in and vendor receipts are separate evidence.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { isMain, readArgs, refuse } from "../args.mjs";
import { requiredTitles } from "./titles.mjs";

export function percentiles(values) {
  if (!values.length || !values.every(v=>Number.isFinite(v) && v>=0)) throw Error("Missing or invalid timing");
  const sorted = [...values].sort((a,b)=>a-b);
  const at = p => Math.round(sorted[Math.ceil(p*sorted.length/100)-1]*10)/10;
  return { n:sorted.length, p50:at(50), p90:at(90), p95:at(95), p99:at(99),
    max:at(100), p99_is_max:sorted.length<100 };
}

export function benchmarkSummary(pages, plays) {
  const group = (rows, fields) => Object.fromEntries(fields.map(k=>[k,percentiles(rows.map(row=>row[k]))]));
  if (pages.length !== 100 || plays.length !== 21 || plays.some(p=>typeof p.warm!=="boolean"))
    throw Error("Incomplete browser benchmark");
  return {
    unit:"ms", method:"nearest rank", navigation:group(pages,["ttfb","dom","load","fcp","ready","interactive"]),
    ...Object.fromEntries([true,false].map(warm=>{
      const samples = plays.filter(p=>p.warm===warm);
      return [warm?"warm":"not_warm",samples.length ? group(samples,["ms","generation","compute"]) : null];
    })),
  };
}

export { requiredTitles };
export function verifySuite(data, mode) {
  const required = requiredTitles(mode);
  const flatten = s => [...(s.specs ?? []), ...(s.suites ?? []).flatMap(flatten)];
  const passing = flatten(data).filter(s => s.tests.some(t=>t.status==="expected" &&
    t.results.length===1 && t.results[0].status==="passed"));
  // Each passing spec certifies at most one required title (bipartite matching),
  // so a single test whose title names several scenarios cannot stand in for all of them.
  const owner = new Map();
  const claim = (text, seen) => passing.some(s => {
    if (!s.title.includes(text) || seen.has(s)) return false;
    seen.add(s);
    if (owner.has(s) && !claim(owner.get(s), seen)) return false;
    owner.set(s, text);
    return true;
  });
  const missing = required.filter(text => !claim(text, new Set()));
  if (missing.length || data.stats.unexpected || data.stats.flaky || data.stats.skipped) {
    const others = flatten(data).filter(s => s.tests.some(t=>t.status!=="expected")).map(s => s.title);
    throw Error("Incomplete Voice suite." + (missing.length ? " Missing required passes: " + missing.join(", ") + "." : "") +
      (others.length ? " Failed, flaky or skipped: " + others.join(", ") + "." : ""));
  }
  return {passed:data.stats.expected, required:required.length};
}

if (isMain(import.meta)) {
  const usage = `Usage: npm run qa:voice -- [--quick | --bench]

Runs the Text to Speech browser tests, several minutes, and writes a receipt to dist/qa/voice-sweep.json.
Run npm run models -- --cache once first: some tests skip without the saved models, and a skip is no pass.

  --quick    Only the core tests, receipt voice-quick.json
  --bench    Only the speed benchmark, receipt voice-bench.json

Set QA_PORT to a free port when another browser run is going. Receipts then go to dist/qa-<port>.`;
  const { quick, bench } = readArgs("qa:voice", usage, { quick: { type: "boolean" }, bench: { type: "boolean" } });
  if (quick && bench) refuse("Run the benchmark separately from the quick checks.", usage);
  const env = {...process.env, QA_MODEL_CACHE:existsSync("dist/qa-models")?"1":"0", QA_VOICE_LOOP:bench?"1":"0"};
  const mode = quick?"quick":bench?"bench":"sweep";
  if (mode==="sweep") {
    const { preflight, preflightError } = await import("../loop/preflight.mjs");
    const problems = preflight(".",{needs:["models"]});
    if (problems.length) { console.error(preflightError(problems,"npm run qa:voice").message); process.exit(1); }
  }
  const git = (...args)=>execFileSync("git",args,{encoding:"utf8"}).trim();
  const commit = git("rev-parse","HEAD");
  const dirty = !!git("status","--porcelain");
  const args = bench ? ["tests/qa/perf/voice-loop.spec.mjs"] : [
    "--workers",quick ? "1" : "2",
    "--grep",quick ? requiredTitles("quick").join("|") :
      "@voice|voice sample helpful feedback|web choice gates reports|/voice ChatGPT shortcut|ChatGPT (direct|routed) results|Voice keeps typed content|Duo preserves edits|Clear cache removes local models",
    // The paused Phonon voices skip in most checkouts: their files are placed by hand.
    "--grep-invert","Phonon 31M|Grok|Claude|^(?!.*@voice).*@transcribe|Links-only host|restricted Voice|host script survives|host input, context|delayed first host|host WAV|built-in story plays|repeated navigation and click",
  ];
  const dir = "dist/qa"+(env.QA_PORT?"-"+env.QA_PORT:"");
  const output = dir+"/voice-"+mode+".json";
  rmSync(output,{force:true});
  if (bench) rmSync(dir+"/voice-latency.json",{force:true});
  // Score records (docs/agent-loop.md): the receipt's counts when it is written, else a failed
  // <mode>.passed with what did pass, so a broken run is recorded and never reads as a pass.
  const { fromVoiceReceipt } = await import("../loop/collect.mjs");
  const { score } = await import("../loop/contracts.mjs");
  const { failedScore, writeGateScores } = await import("../loop/gate-scores.mjs");
  const write = records => writeGateScores("voice-qa", records, {log:console.log});
  const failed = () => {
    let passed = null;
    try { passed = JSON.parse(readFileSync(dir+"/results.json","utf8")).stats.expected; } catch { /* no report */ }
    const fields = {check:"voice-qa", tool:"voice", metric:mode+".passed", unit:"count", better:"higher", git:{commit, dirty}};
    write([Number.isInteger(passed) ? {...score({...fields, value:passed}), verdict:"fail"} : failedScore(fields)]);
  };
  const result = spawnSync("npm",["run","qa","--",...args],{env,stdio:"inherit"});
  if (result.status!==0) { failed(); process.exit(result.status||1); }
  const data = JSON.parse(readFileSync(dir+"/results.json","utf8"));
  let counts;
  try { counts = verifySuite(data,mode); } catch (error) { failed(); throw error; }
  const receipt = {mode, commit, dirty, started:data.stats.startTime, local:true,
    cached_weights_configured:env.QA_MODEL_CACHE==="1", ...counts,
    signed_in_chatgpt:"unchecked", posthog_delivery:"unchecked", sentry_delivery:"unchecked"};
  if (bench) {
    const attachments = data.suites[0].specs[0].tests[0].results[0].attachments;
    const get = name => JSON.parse(Buffer.from(attachments.find(a=>a.name===name).body,"base64"));
    const summary = benchmarkSummary(get("navigation.json"),get("playback.json.txt"));
    writeFileSync(dir+"/voice-latency.json",JSON.stringify(summary,null,2));
    receipt.latency = summary;
  }
  if (commit!==git("rev-parse","HEAD")) throw Error("Commit changed during Voice QA");
  receipt.dirty ||= !!git("status","--porcelain");
  writeFileSync(output,JSON.stringify(receipt,null,2));
  console.log(receipt);
  write(fromVoiceReceipt(receipt));
}
