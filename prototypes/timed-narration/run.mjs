// node run.mjs source.srt reviewed.json new-output-directory
// reviewed.json: { "from": "es", "to": "en", "phrases": { "Hola.": "Hello." } }
// Exact translation memory only. Requires a locally cached ToolDrawer English voice.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { timedNarration } from "./pipeline.mjs";

async function run(input, memory, output) {
  if (!input || !memory || !output) throw new Error("Expected subtitles, translation memory and a new output folder.");
  if (existsSync(output)) throw new Error("Choose a new output folder.");
  const { from, to, phrases } = JSON.parse(await readFile(memory, "utf8")) ?? {};
  if (!phrases || typeof phrases !== "object" || Array.isArray(phrases)) {
    throw new Error("Provide a map of reviewed Spanish and English phrases.");
  }
  const work = await mkdtemp(join(tmpdir(), "td-narration-"));
  try {
    const result = await timedNarration(await readFile(input, "utf8"), {
      from, to,
      translate: text => ({ language: to, text: Object.hasOwn(phrases, text) ? phrases[text] : null }),
      speak(text, { number }) {
        const path = join(work, `${number}.wav`);
        const child = spawnSync("tooldrawer", ["speak", "--offline", "--no-compact", "-o", path, "--json"], {
          input: text,
          env: { ...process.env, TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomUUID().replaceAll("-", "").slice(0, 10) },
        });
        if (child.status !== 0) throw new Error(`Offline speech failed for cue ${number}. Check the local CLI and model cache.`);
        return readFile(path);
      },
    });
    const { status, timings, srt, wav } = result;
    await mkdir(output, { mode: 0o700 });
    await writeFile(join(output, "english.srt"), srt);
    if (wav) await writeFile(join(output, "english.wav"), wav);
    await writeFile(join(output, "timings.json"), JSON.stringify({ status, sampleRate: 24000, timings }, null, 2));
    console.log(JSON.stringify({ status, output, cues: timings.length, overflows: timings.filter(t => t.overflow).length }));
    if (!wav) process.exitCode = 2;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

run(...process.argv.slice(2)).catch(error => {
  console.error(error instanceof SyntaxError ? "Invalid translation memory JSON." : error.message);
  process.exitCode = 1;
});
