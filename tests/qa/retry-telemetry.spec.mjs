// Exercise the real Retry gesture locally. Only the opted-in website can report
// a direct link. A default card can show ordered attempts in the same view.
import { test, expect } from "./fixture.mjs";
import { capture } from "./capture-metrics.mjs";
import { cardHost } from "./coverage-card.mjs";
import { liveTools } from "./live-tools.mjs";
import { WIDE_CLIP } from "./helpers/reframe.mjs";
import { FAILURE } from "../../scripts/qa/telemetry-coverage.mjs";
import { validEvent } from "../../src/worker/event-schema.js";

for (const { id } of liveTools) for (const card of [false, true]) {
  const surface = card ? "panel" : "web";
  test(`@${id} @telemetry ${card ? "@embedded" : "@site"} ${surface} retry after a blocked download`, async ({ page, request }) => {
    // A refusal ends each attempt promptly. A network disconnect would
    // exercise the downloader's backoff before the person could press Retry.
    await page.route(url => url.protocol === "https:" && url.hostname !== "tooldrawer.app",
      route => route.fulfill({ status: 403, headers: { "access-control-allow-origin": "*" } }));
    const events = await capture(page);
    const target = card ? await cardHost(page, request, id) : page;
    if (!card) {
      await page.goto("/support#usage");
      await page.locator("#usage-choice").check();
      await page.goto("/" + id);
    }
    const root = target.locator(`main[data-panel="${id}"]`);
    await expect(root).toBeVisible();
    if (id === "voice") {
      if (!card) {
        await root.locator("#v-editBtn").click();
        await root.locator("#v-editor").fill("A yellow sail crossed the quiet harbor.");
        await root.locator("#v-editBtn").click();
      }
      await root.locator("#v-playBtn").click();
    } else if (id === "transcribe") await root.locator("#tx-sampleBtn").click();
    else if (["edit-video", "add-captions", "reframe-video", "find-moments", "remove-music"].includes(id))
      await root.locator("input[type=file]").setInputFiles(id === "remove-music" ? "public/examples/speech/v1/af_heart-draft.mp3" : WIDE_CLIP);
    else await root.getByRole("button", { name: "Try a sample" }).click();

    // Keep both downloads blocked. A repeat failure needs a fresh run and
    // its own error even when it happens within the two-second dedupe window.
    const attempts = () => events.filter(e => e.tool === id && ["run_started", "run_finished"].includes(e.event))
      .sort((a, b) => a.seq - b.seq);
    await expect.poll(() => attempts().length, { timeout: 60_000 }).toBeGreaterThanOrEqual(2);
    expect(FAILURE).toContain(attempts()[1].action);
    const name = id === "voice" ? /^(Read aloud again|Play)/ : / again$/;
    await root.getByRole("button", { name, exact: true }).filter({ visible: true }).first().click();
    await expect.poll(() => attempts().length, { timeout: 60_000 }).toBeGreaterThanOrEqual(4);

    // Batches may arrive out of order. Check the page sequence and both pairs.
    const runs = attempts();
    expect(runs.map(e => e.event)).toEqual(["run_started", "run_finished", "run_started", "run_finished"]);
    const [first, failure, retry, end] = runs;
    expect(first.view_id).toBeTruthy();
    expect(first.run).toBeTruthy();
    expect(retry.run).toBeTruthy();
    expect(retry.run).not.toBe(first.run);
    expect(new Set(runs.map(e => e.seq)).size).toBe(4);
    for (const [start, finish] of [[first, failure], [retry, end]]) {
      expect(finish.run).toBe(start.run);
      expect(FAILURE).toContain(finish.action);
      expect(finish.err_code).toBeTruthy();
      const errors = events.filter(e => e.event === "error" && e.run === start.run && !e.fallback);
      expect(errors).toHaveLength(1);
      expect(errors[0].seq).toBeGreaterThan(start.seq);
      expect(errors[0].seq).toBeLessThan(finish.seq);
      expect(errors[0].err_code).toBe(finish.err_code);
    }
    for (const e of runs) expect(e).toMatchObject({ surface, view_id: first.view_id, visit: first.visit });
    expect(events.every(validEvent)).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/yellow sail|story\.mp4|af_heart-draft|https?:\/\//i);
    if (card) expect(events.every(e => e.basic === true)).toBe(true);
    else {
      expect(first.retry_of).toBeUndefined();
      for (const e of [retry, end]) expect(e).toMatchObject({ retry: true, retry_of: first.run, workflow: first.run });
    }
    // Keep the evidence to fixed labels and counts. No raw reports or panel tickets.
    test.info().annotations.push({ type: "retry", description: JSON.stringify({
      surface, id, events: events.length, linkage: card ? "after_failure" : "linked",
      sequence: runs.map(e => [e.seq, e.action, e.err_code]),
      errors: events.filter(e => e.event === "error").map(e => [e.seq, e.action, e.err_code, runs.findIndex(r => r.run === e.run)]),
    }) });
  });
}
