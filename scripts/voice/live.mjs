// Offline cross-check of controlled post-release evidence. No credentials or vendor rows.
// A match says the supplied receipts agree. It cannot prove who operated a panel.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {inspectWav} from "../voice-wav.mjs";

const usage = "Use node scripts/voice/live.mjs DIRECTORY RELEASE_SHA APP_BUILD [--require-link]";

// A misspelt or extra argument must never fall back to the check without links.
export function liveArgs(argv) {
  const flags = argv.filter(a => a.startsWith("-")), args = argv.filter(a => !a.startsWith("-"));
  if (args.length !== 3 || flags.some(f => f !== "--require-link")) throw Error(usage);
  const [dir, release, build] = args;
  return {dir, release, build, requireLink:flags.includes("--require-link")};
}

// A recipe scored with --require-link that passed, and whose counts show one
// offer handed once to one linked start and finish.
const linkProven = r => r.link_required === true && r.linked_starts === 1 && r.link_rows?.offers === 1 &&
  r.link_rows.starts === 1 && r.link_rows.finishes === 1 && r.link_rows.linked + r.link_rows.results === 1;

export function reviewLive({release, build, recipes, vendor, audio, requireLink = false}) {
  if (!/^[0-9a-f]{40}$/.test(release) || !/^[0-9a-f]{12}$/.test(build)) throw Error("Invalid release or build");
  if (typeof requireLink !== "boolean") throw Error("requireLink must be true or false");
  const checks = {};
  const windows = [];
  let linked = 0, proven = 0;
  for (const key of ["nova","george","retry"]) {
    const r = recipes[key];
    const a = Date.parse(r.from), b = Date.parse(r.to);
    const safe = a < b && b-a <= 3600000 && windows.every(([lo,hi])=> b<=lo || a>=hi);
    windows.push([a,b]);
    checks[key] = safe && r.sha === release && r.build_required === build && r.recipe === key &&
      r.build_rows?.matched === 4 && r.build_rows.missing === 0 && r.build_rows.mismatched === 0 &&
      r.panel_checks_passed === true && r.failed_checks?.length === 0 && r.out_of_scope === 0 &&
      (key === "retry" || r.controls_required === true) && r.runs?.length === 2 &&
      r.runs.every(run => a <= Date.parse(run.time) && Date.parse(run.time) < b);
    if (checks[key] && r.linked_starts > 0) linked++;
    if (requireLink) checks[key+"_link"] = linkProven(r);
    if (checks[key] && linkProven(r)) proven++;
  }
  checks.delivery = vendor.release === release && vendor.ok === true &&
    vendor.expected === 6 && vendor.matched_posthog === 6 && vendor.sentry?.ok === true &&
    vendor.sentry.failures === 1 && vendor.sentry.verified === 1;
  for (const [key,index] of [["nova",1],["george",0]]) {
    const file = audio[key], take = recipes[key].runs?.[index];
    checks[key+"_audio"] = file.ok === true && take?.confirmed === 1 &&
      Math.round(file.format.duration_s) === take.audio_s &&
      file.sha256.pcm !== audio[key==="nova"?"george":"nova"].sha256.pcm;
  }
  return {release,build,link_required:requireLink,checks,receipts_agree:Object.values(checks).every(Boolean),
    recipes_with_linked_starts:linked,recipes_with_verified_links:proven,
    spoken_words:"review separately",opt_out_window:"review separately"};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const {dir, release, build, requireLink} = liveArgs(process.argv.slice(2));
    const read = name => readFileSync(join(dir,name));
    const json = name => JSON.parse(read(name+".json"));
    const result = reviewLive({release, build, requireLink, vendor:json("vendor-proof"),
      recipes:{nova:json("nova"), george:json("george"), retry:json("retry")},
      audio:{nova:inspectWav(read("Nova.wav")), george:inspectWav(read("George.wav"))}});
    console.log(JSON.stringify(result,null,2));
    if (!result.receipts_agree) process.exitCode = 1;
  } catch {
    console.error("Incomplete evidence. "+usage);
    process.exitCode = 2;
  }
}
