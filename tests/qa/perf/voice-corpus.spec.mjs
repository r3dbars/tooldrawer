import { test, expect, wav } from "../fixture.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { inspectWav } from "../../../scripts/voice-wav.mjs";

// Synthesizes the fixed synthetic corpus with the downloaded local small model and checks
// each exported WAV offline. Only ids, measurements and hashes are written or reported:
// script text and WAV bytes stay out of logs, attachments and failure messages.
const corpusBytes = readFileSync(new URL("../../fixtures/voice-corpus.json", import.meta.url));
const corpus = JSON.parse(corpusBytes);
const sha256 = value => createHash("sha256").update(value).digest("hex");
const normalized = text => text.replace(/\s+/g, " ").trim();

async function exportWav(page) {
  const pending = page.waitForEvent("download", { timeout: 120_000 });
  await page.locator("#v-wavBtn").click();
  const file = await pending;
  expect(file.suggestedFilename().toLowerCase(), "WAV file name").toMatch(/\.wav$/);
  return readFile(await file.path());
}

test("@corpus twelve synthetic scripts export distinct, clean WAVs from the local model", async ({ page }, info) => {
  test.setTimeout(600_000);
  expect(corpus.length, "corpus size").toBe(12);
  expect(new Set(corpus.map(entry => entry.id)).size, "unique ids").toBe(12);
  expect(new Set(corpus.map(entry => normalized(entry.text))).size, "unique scripts").toBe(12);
  for (const { id, text } of corpus) {
    expect(id, "fixture id").toMatch(/^[a-z0-9-]+$/);
    expect(typeof text === "string" && normalized(text).length > 0, id + " has text").toBe(true);
  }

  await page.addInitScript(() => localStorage.setItem("tooldrawer:voice-model", "small"));
  await page.goto("/voice");
  await expect(page.locator("#v-model")).toHaveValue("small");
  await expect(page.locator("#v-speed")).toHaveAttribute("value", "1");

  const reader = page.locator("#v-reader"), editor = page.locator("#v-editor");
  const scores = { corpus_sha256: sha256(corpusBytes), model: "small", results: [] };
  const scoresPath = info.outputPath("scores.json");
  for (const { id, text } of corpus) await test.step(id, async () => {
    await page.locator("#v-editBtn").click();
    await editor.fill(text);
    await editor.press("Escape");
    await expect(editor).toBeHidden();
    // Compare digests so a mismatch never prints the script.
    await expect.poll(async () => sha256(normalized(await reader.textContent() ?? "")), {
      message: id + " reader shows the script",
    }).toBe(sha256(normalized(text)));

    const bytes = await exportWav(page);
    expect(wav(bytes), id + " duration").toBeGreaterThan(0.5);
    const { ok, failed, checks, format, sha256: hashes, levels, silence, clipping, tail } = inspectWav(bytes);
    scores.results.push({ id, chars: text.length, ok, failed, checks, format, sha256: hashes, levels, silence, clipping, tail });
    await writeFile(scoresPath, JSON.stringify(scores, null, 2));
  });
  await info.attach("scores.json", { path: scoresPath, contentType: "application/json" });

  const { results } = scores;
  expect(results.map(r => r.id)).toEqual(corpus.map(entry => entry.id));
  expect(results.filter(r => !r.ok).map(r => r.id + ": " + r.failed.join(",")), "inspectWav failures").toEqual([]);
  expect(new Set(results.map(r => r.sha256.pcm)).size, "distinct PCM per script").toBe(12);
  // The one long clause must produce the longest take, or it was cut short.
  const longest = corpus.reduce((a, b) => (b.text.length > a.text.length ? b : a)).id;
  const byDuration = results.reduce((a, b) => (b.format.duration_s > a.format.duration_s ? b : a)).id;
  expect(byDuration, "longest script gives the longest WAV").toBe(longest);
});
