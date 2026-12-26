// Times local Kokoro speech in four situations: a cold cache, a new process
// that already has the files, a new script in a warm process, and a replay
// of the same script. Never counts replay as fresh generation.
//
//   npm run bench:local-speech
//   npm run bench:local-speech -- --repeats 3 --json
//   npm run bench:local-speech -- --cold
//   node scripts/bench/local-speech.mjs --help
//
// --cold uses an empty throwaway cache for one download. Default repeats are 3.
// Targets from docs/local-runtime-plan.md: 5s cold speech, 1s a new script on a
// warm model. Small samples are exploratory. Results go to stdout.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isMain, readArgs } from "../args.mjs";

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SPEAK_URL = new URL("../../packages/tooldrawer/src/tools/speak.mjs", import.meta.url).href;

export const TARGETS = Object.freeze({
  cold_cache: { firstAudioMs: 5000, wavMs: 5000 },
  cached_disk: { firstAudioMs: 5000, wavMs: 5000 },
  warm_process: { firstAudioMs: 1000, wavMs: 1000 },
});

const SCRIPTS = Object.freeze([
  "The ferry leaves at nine, and the last bus meets it by the old lighthouse.",
  "Please water the tomatoes tonight. The hose is behind the shed.",
  "Our train was late again, so we walked along the canal.",
  "Turn left after the bakery and keep going until the road meets the river.",
  "The recipe needs two lemons, a cup of rice and more patience than you would expect.",
  "She folded the map, checked the weather once more and set off across the quiet valley.",
]);

export function classifySpeechRun({ replay, warmSession, cachedModel }) {
  if (replay) return "replay";
  if (warmSession) return "warm_process";
  if (cachedModel) return "cached_disk";
  return "cold_cache";
}

export function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function summarizeBucket(rows) {
  const first = rows.map((row) => row.firstAudioMs);
  const wav = rows.map((row) => row.wavMs);
  return {
    samples: rows.length,
    failures: 0,
    firstAudioMs: { median: percentile(first, 50), p95: percentile(first, 95) },
    wavMs: { median: percentile(wav, 50), p95: percentile(wav, 95) },
  };
}

function facts(result) {
  return {
    kind: classifySpeechRun(result),
    cachedModel: Boolean(result.cachedModel),
    warmSession: Boolean(result.warmSession),
    replay: Boolean(result.replay),
    firstAudioMs: result.firstAudioMs,
    wavMs: result.wavMs,
    generatedGroups: result.generatedGroups,
    reusedGroups: result.reusedGroups,
    sha256: result.sha256,
  };
}

async function spawnSpeak(text, env, { offline = true } = {}) {
  const source = `
    import { speakToBuffer } from ${JSON.stringify(SPEAK_URL)};
    const result = await speakToBuffer({ text: ${JSON.stringify(text)}, offline: ${JSON.stringify(offline)} });
    console.log(JSON.stringify({
      cachedModel: result.cachedModel,
      warmSession: result.warmSession,
      replay: result.replay,
      firstAudioMs: result.firstAudioMs,
      wavMs: result.wavMs,
      generatedGroups: result.generatedGroups,
      reusedGroups: result.reusedGroups,
      sha256: result.sha256,
    }));
  `;
  const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "-e", source], {
    cwd: ROOT,
    env: { ...process.env, ...env, TOOLDRAWER_DIAGNOSTICS: "0" },
    maxBuffer: 2 * 1024 * 1024,
  });
  return facts(JSON.parse(stdout.trim().split("\n").at(-1)));
}

function vsTarget(kind, summary) {
  const target = TARGETS[kind];
  if (!target || !summary.samples) return { exploratory: true };
  return {
    exploratory: summary.samples < 5,
    firstAudioMs: summary.firstAudioMs.median != null ? summary.firstAudioMs.median <= target.firstAudioMs : null,
    wavMs: summary.wavMs.median != null ? summary.wavMs.median <= target.wavMs : null,
  };
}

export async function runLocalSpeechBench({ repeats = 3, cold = false, json = false } = {}) {
  const env = {};
  let scratch;
  if (cold) {
    scratch = await mkdtemp(join(tmpdir(), "td-speech-cold-"));
    env.TOOLDRAWER_CACHE_DIR = scratch;
    env.QA_MODEL_DIR = "";
  }
  const buckets = { cold_cache: [], cached_disk: [], warm_process: [], replay: [] };
  const failures = [];
  try {
    if (cold) {
      try {
        const row = await spawnSpeak(SCRIPTS[0], env, { offline: false });
        buckets[row.kind].push(row);
      } catch (error) {
        failures.push({ kind: "cold_cache", message: error.message });
      }
    }

    for (let i = 0; i < repeats; i++) {
      try {
        const row = await spawnSpeak(SCRIPTS[i % SCRIPTS.length], env, { offline: true });
        buckets[row.kind].push(row);
      } catch (error) {
        failures.push({ kind: "cached_disk", message: error.message });
      }
    }

    const { speakToBuffer } = await import(SPEAK_URL);
    await speakToBuffer({ text: SCRIPTS[0], offline: true });
    for (let i = 0; i < repeats; i++) {
      const text = SCRIPTS[(i + 1) % SCRIPTS.length];
      try {
        const warm = facts(await speakToBuffer({ text, offline: true }));
        buckets[warm.kind].push(warm);
        const replayed = facts(await speakToBuffer({ text, offline: true }));
        buckets[replayed.kind].push(replayed);
      } catch (error) {
        failures.push({ kind: "warm_process", message: error.message });
      }
    }
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }

  const report = {
    tool: "speak",
    surface: "cli",
    host: process.platform,
    arch: process.arch,
    node: process.versions.node,
    repeats,
    cold,
    targetsMs: TARGETS,
    buckets: Object.fromEntries(Object.entries(buckets).map(([kind, rows]) => {
      const summary = summarizeBucket(rows);
      summary.failures = failures.filter((item) => item.kind === kind).length;
      return [kind, { ...summary, vsTarget: vsTarget(kind, summary), rows }];
    })),
    failures,
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return report;
  }

  console.log(`Local speech reuse (${report.host} ${report.arch}, Node ${report.node}, repeats ${repeats}${cold ? ", cold cache" : ""})`);
  console.log("kind            n  first median  first p95  wav median  wav p95  vs 5s/1s");
  for (const kind of ["cold_cache", "cached_disk", "warm_process", "replay"]) {
    const bucket = report.buckets[kind];
    const fmt = (value) => value == null ? "   n/a" : String(value).padStart(6);
    const target = TARGETS[kind];
    const ok = !target || !bucket.samples ? "exploratory"
      : (bucket.vsTarget.firstAudioMs ? "ok" : "over");
    console.log(
      `${kind.padEnd(14)} ${String(bucket.samples).padStart(2)}  ${fmt(bucket.firstAudioMs.median)} ms  ${fmt(bucket.firstAudioMs.p95)} ms  ${fmt(bucket.wavMs.median)} ms  ${fmt(bucket.wavMs.p95)} ms  ${ok}`,
    );
  }
  if (failures.length) console.log(`failures: ${failures.map((item) => item.kind + ": " + item.message).join("; ")}`);
  console.log("Replay is not fresh generation. Small samples are exploratory.");
  return report;
}

if (isMain(import.meta)) {
  const args = readArgs("bench:local-speech", import.meta, {
    repeats: { type: "string", default: "3" },
    cold: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  });
  const repeats = Number.parseInt(args.repeats, 10);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) {
    console.error(" --repeats must be an integer from 1 to 20.");
    process.exit(2);
  }
  const report = await runLocalSpeechBench({ repeats, cold: args.cold, json: args.json });
  process.exit(report.failures.length ? 1 : 0);
}
