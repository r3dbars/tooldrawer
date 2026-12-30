// Which run, and which visit, a report belongs to. Each case takes the steps a person would,
// reads the saved file back, and checks the reports on their own. Reports never leave the test.
import { test, expect, download } from "./fixture.mjs";
import { capture, intercepted } from "./capture-metrics.mjs";
import { cardHost } from "./coverage-card.mjs";
import { validEvent } from "../../src/worker/event-schema.js";

const JFK = /ask not what your country can do for you/i, STORY = /red kite flew across the sky/i;
const jfk = "public/examples/jfk.wav", story = "public/examples/story.mp4";
const of = (events, event) => events.filter(e => e.event === event);
const started = events => of(events, "run_started");
const damaged = { name: "maple-harbor.wav", mimeType: "audio/wav", buffer: Buffer.from("not a recording") };
const empty = { name: "maple-harbor.wav", mimeType: "audio/wav", buffer: Buffer.alloc(0) };

async function detailed(page, path) {
  const events = await capture(page);
  await page.goto("/support#usage");
  await page.locator("#usage-choice").check();
  await page.goto(path);
  events.length = 0;
  return events;
}
function clean(events) {
  expect(events.filter(e => !validEvent(structuredClone(e)))).toEqual([]);
  expect(JSON.stringify(events)).not.toMatch(/maple|harbor|red kite|ask not|\.wav|\.mp4|\.png/i);
}

for (const answer of ["confirmed", "refused", "refused after diagnostics went off and on"]) {
  test(`@transcribe @telemetry @embedded a save the chat ${answer} late belongs to the transcript it was for`, async ({ page, request }) => {
    test.setTimeout(240_000);
    const events = await capture(page);
    const card = await cardHost(page, request, "transcribe");
    const root = card.locator('main[data-panel="transcribe"]'), output = root.locator("#tx-output");
    await root.locator("#tx-file").setInputFiles(jfk);
    await expect(output).toHaveText(JFK, { timeout: 120_000 });
    const first = await output.innerText();
    await page.evaluate(() => { window.holdSave = true; });
    await root.locator("#tx-txtBtn").click();
    await card.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForFunction(() => window.answerSave);
    expect(await page.evaluate(() => window.saves.map(s => s.text))).toEqual([first + "\n"]);
    await expect.poll(() => of(events, "export").some(e => e.action === "host_requested")).toBe(true);
    const off = answer.includes("off and on");
    if (off) {
      // The question covers the card, so press the card's own switch from code.
      const toggle = () => card.evaluate(() =>
        [...document.querySelectorAll("button")].find(b => /^Turn (on|off) diagnostics$/.test(b.textContent)).click());
      await toggle();
      await toggle();
    }
    // The next recording finishes while the chat still holds the first save.
    await root.locator("#tx-file").setInputFiles(story);
    await expect(output).toHaveText(STORY, { timeout: 120_000 });
    const before = events.length;
    await page.evaluate(result => window.answerSave(result), answer === "confirmed" ? {} : { isError: true });
    const dialog = card.getByRole("dialog", { name: "Save file" });
    if (answer === "confirmed") await expect(dialog).toBeHidden();
    else await dialog.getByRole("button", { name: "Close" }).click();
    await page.waitForTimeout(1500);

    const saves = of(events, "export"), [run] = started(events), late = events.slice(before);
    expect(saves.every(e => e.run === run.run)).toBe(true);
    const actions = saves.map(e => e.action), sent = ["requested", "dialog_opened", "approved", "host_requested"];
    expect(actions).toEqual(off ? sent : [...sent, answer === "confirmed" ? "host_confirmed" : "failed"]);
    expect(of(late, "error").map(e => [e.action, e.err_code, e.run]))
      .toEqual(answer === "refused" ? [["export", "host_refused", run.run]] : []);
    // The chat's own note about the second transcript never says it was saved.
    const notes = await page.evaluate(() => (window.outcomes || []).map(o => o.structuredContent.tooldrawer_run.saved));
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.at(-1)).toBe("no");
    clean(events);
  });
}

for (const [how, file] of [["damaged", damaged], ["empty", empty], ["cancelled", story]]) {
  test(`@transcribe @telemetry @site after a ${how} replacement the TXT and its report are the first transcript's`, async ({ page }) => {
    test.setTimeout(240_000);
    const events = await detailed(page, "/transcribe");
    const output = page.locator("#tx-output"), input = page.locator("#tx-file");
    await input.setInputFiles(jfk);
    await expect(output).toHaveText(JFK, { timeout: 120_000 });
    const first = await output.innerText();
    await input.setInputFiles(file);
    if (how === "cancelled") await page.locator("#tx-cancel").click();
    else await expect(page.locator("#tx-err")).toBeVisible({ timeout: 30_000 });
    await expect(output).toHaveText(first);
    const saved = await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/);
    expect(saved.toString()).toBe(first + "\n");
    await expect.poll(() => of(events, "export").length).toBe(2);
    const [original, replacement] = started(events);
    expect(replacement.run).not.toBe(original.run);
    expect(of(events, "export").map(e => [e.action, e.run])).toEqual([["requested", original.run], ["browser_started", original.run]]);
    expect(of(events, "run_finished").map(e => [e.run, e.action]))
      .toEqual([[original.run, "ready"], [replacement.run, how === "cancelled" ? "cancelled" : "failed"]]);
    expect(of(events, "ttfv").map(e => e.run)).toEqual([original.run]);
    clean(events);
  });
}

test("@upscale @telemetry @site after a rejected photo the PNG and its report are the first photo's", async ({ page }) => {
  test.setTimeout(240_000);
  const events = await detailed(page, "/upscale");
  const root = page.locator('main[data-panel="upscale"]'), save = root.getByRole("button", { name: "Save PNG", exact: true });
  await root.locator(".intake .example").click();
  await expect(save).toBeEnabled({ timeout: 120_000 });
  const first = await download(page, save, /\.png$/);
  await root.locator("input[type=file]").setInputFiles({ name: "maple-harbor.png", mimeType: "image/png", buffer: Buffer.from("not a photo") });
  const rejected = () => of(events, "run_finished").find(e => e.action === "failed");
  await expect.poll(rejected, { timeout: 30_000 }).toBeTruthy();
  const again = await download(page, save, /\.png$/);
  expect(again.equals(first)).toBe(true);
  await expect.poll(() => of(events, "export").length).toBe(4);
  // Making each PNG is a short run of its own. Its workflow names the photo it was made from.
  const [original] = started(events), saves = of(events, "export");
  expect(rejected().run).not.toBe(original.run);
  expect(new Set(saves.map(e => e.workflow))).toEqual(new Set([original.run]));
  expect(saves.map(e => e.run)).not.toContain(rejected().run);
  expect(of(events, "ttfv").map(e => e.run)).toEqual([original.run]);
  clean(events);
});

test("@transcribe @telemetry @site @mic Retry of a kept recording after a failed file is the recording's retry", async ({ page, context }) => {
  test.setTimeout(240_000);
  const events = await detailed(page, "/transcribe");
  const models = /^https:\/\/(?:models\.tooldrawer\.app|(?:[\w.-]+\.)?(?:huggingface\.co|hf\.co))\//;
  const block = route => route.abort("namenotresolved");
  await context.route(models, block);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext();
      await audio.resume();
      const source = audio.createBufferSource(), out = audio.createMediaStreamDestination();
      source.buffer = await audio.decodeAudioData(await (await fetch("/examples/jfk.wav")).arrayBuffer());
      source.connect(out);
      source.onended = () => { window.micEnded = true; };
      source.start();
      return out.stream;
    };
  });
  const record = page.locator("#tx-recBtn"), retry = page.locator("#tx-retry");
  await record.click();
  await page.waitForFunction(() => window.micEnded, null, { timeout: 40_000 });
  await record.click();
  await expect(retry).toBeVisible({ timeout: 90_000 });
  await page.locator("#tx-file").setInputFiles(damaged);
  await expect.poll(() => of(events, "run_finished").length, { timeout: 60_000 }).toBe(2);
  await context.unroute(models, block);
  await retry.click();
  await expect(page.locator("#tx-output")).toHaveText(JFK, { timeout: 120_000 });
  const text = await page.locator("#tx-output").innerText();
  expect((await download(page, page.locator("#tx-txtBtn"), /\.txt$/)).toString()).toBe(text + "\n");
  await expect.poll(() => of(events, "export").length).toBe(2);
  const [take, , again] = started(events);
  expect(again.retry_of).toBe(take.run);
  expect(of(events, "ttfv").map(e => [e.run, e.input_kind])).toEqual([[again.run, "mic"]]);
  expect(new Set(of(events, "export").map(e => e.run))).toEqual(new Set([again.run]));
  clean(events);
});

// ---- What a person turned off stays off. These count every request, basic reports too. ----
// Pass `detailed` only where detailed reports were turned on; otherwise the fixture allows basic ones alone.
async function reports(page, reply = () => 202, { detailed = false } = {}) {
  const sent = [];
  await page.context().route(/\/api\/events$/, route => {
    const events = JSON.parse(route.request().postData());
    if (detailed) intercepted.add(route.request());
    sent.push(events);
    return route.fulfill({ status: reply(sent.length), body: "" });
  });
  return sent;
}

test("@site @telemetry an opt-out the browser cannot save warns and stops this page's reports", async ({ page }) => {
  const sent = await reports(page);
  await page.goto("/support#usage");
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  await page.evaluate(() => {
    Object.getPrototypeOf(localStorage).setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
  });
  await page.locator("#basic-choice").uncheck({ force: true });
  await expect(page.locator("#usage-state")).toHaveText(
    "Reports are off on this page. Your browser couldn’t confirm the change. Other tabs and future visits may still send reports.");
  await expect(page.locator("#basic-choice")).toBeDisabled();
  await expect(page.locator("#usage-choice")).toBeDisabled();
  await page.waitForTimeout(1000);
  const before = sent.length;
  await page.evaluate(() => {
    for (const type of ["focus", "pageshow", "pagehide"]) window.dispatchEvent(new Event(type));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(3000);
  expect(sent.length).toBe(before);
});

test("@site @telemetry turning reports off in another tab ends a report that was waiting to be sent again", async ({ page, context }) => {
  const sent = await reports(page, () => 429);
  await page.goto("/transcribe");
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  const other = await context.newPage();
  await other.goto("/support#usage");
  await other.locator("#basic-choice").uncheck();
  await other.close();
  await page.waitForTimeout(500);
  const before = sent.length;
  // Retries come after about 2 and 20 seconds.
  await page.waitForTimeout(24_000);
  expect(sent.length).toBe(before);
});

test("@site @telemetry reports off and on again in another tab drops what was waiting in this one", async ({ page, context }) => {
  const sent = await reports(page);
  await page.goto("/transcribe");
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  const old = sent.flat()[0].visit;
  // Hold back the news of the change, as in a tab the browser has paused.
  await page.evaluate(() => {
    window.addEventListener("storage", e => e.stopImmediatePropagation(), true);
    window.addEventListener("focus", e => e.stopImmediatePropagation(), true);
    document.addEventListener("visibilitychange", e => e.stopImmediatePropagation(), true);
  });
  const other = await context.newPage();
  await other.goto("/support#usage");
  await other.locator("#basic-choice").uncheck();
  await other.locator("#basic-choice").check();
  await other.close();
  const before = sent.length;
  await page.locator("#tx-file").setInputFiles(damaged);
  await expect(page.locator("#tx-err")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(3000);
  const later = sent.slice(before).flat();
  expect(later.length).toBeGreaterThan(0);
  expect(later.some(e => e.visit === old)).toBe(false);
  expect(JSON.stringify(sent)).not.toMatch(/generation|"basic-\d/);
});

test("@site @telemetry a browser that cannot save the opt-out counter leaves reports off", async ({ page }) => {
  const sent = await reports(page);
  await page.goto("/support#usage");
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  await page.locator("#basic-choice").uncheck();
  await page.waitForTimeout(500);
  const before = sent.length;
  await page.evaluate(() => {
    const stores = Object.getPrototypeOf(localStorage), { setItem } = stores;
    stores.setItem = function (key, value) {
      if (key.endsWith("-generation")) throw new DOMException("Full", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  await page.locator("#basic-choice").check({ force: true }).catch(() => {}); // It is unchecked again at once.
  await expect(page.locator("#basic-choice")).toBeDisabled();
  await expect(page.locator("#basic-choice")).not.toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem("td-basic-v1"))).toBe("off");
  await page.waitForTimeout(3000);
  expect(sent.length).toBe(before);
});

test("@site @telemetry a visit ends after 30 minutes, also for a page the browser brought back", async ({ page }) => {
  await page.clock.install();
  const sent = await reports(page);
  const visits = () => [...new Set(sent.flat().map(e => e.visit))];
  await page.goto("/transcribe");
  await page.clock.runFor(1000);
  await expect.poll(() => visits().length).toBe(1);
  await page.clock.fastForward(31 * 60_000);
  await page.locator("#tx-file").setInputFiles(damaged);
  await expect(page.locator("#tx-err")).toBeVisible({ timeout: 30_000 });
  await page.clock.runFor(1000);
  await expect.poll(() => visits().length).toBe(2);
  const old = sent.flat().find(e => e.visit === visits()[0]);
  const fresh = sent.flat().filter(e => e.visit === visits()[1]);
  expect(fresh.every(e => e.view_id !== old.view_id)).toBe(true);
  // Chrome does not keep test pages, so the return itself is sent as an event.
  await page.clock.fastForward(31 * 60_000);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await page.locator("#tx-file").setInputFiles(damaged);
  await page.clock.runFor(1000);
  await expect.poll(() => visits().length).toBe(3);
});

// Reports are optional and the tools are not. Whatever the browser does with storage, a person
// still gets a transcript and a file, and no report leaves unless the choice could be read.
for (const [name, block] of [
  ["storage throws when it is read", () => {
    for (const key of ["localStorage", "sessionStorage"])
      Object.defineProperty(window, key, { configurable: true, get() { throw new DOMException("Denied", "SecurityError"); } });
  }],
  ["storage is missing", () => {
    for (const key of ["localStorage", "sessionStorage"]) Object.defineProperty(window, key, { configurable: true, value: undefined });
  }],
]) {
  test("@transcribe @telemetry @site when " + name + " nothing is reported and the tool still works", async ({ page }) => {
    test.setTimeout(240_000);
    const sent = await reports(page);
    await page.addInitScript(block);
    await page.goto("/transcribe");
    await page.locator("#tx-file").setInputFiles(jfk);
    const output = page.locator("#tx-output");
    await expect(output).toHaveText(JFK, { timeout: 120_000 });
    const saved = await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/);
    expect(saved.toString()).toBe(await output.innerText() + "\n");
    await page.waitForTimeout(1500);
    expect(sent).toEqual([]);
    await page.goto("/support#usage");
    await expect(page.locator("#usage-state")).toHaveText(/^Reports are off on this page\./);
    await page.waitForTimeout(1500);
    expect(sent).toEqual([]);
  });
}

test("@transcribe @telemetry @site after an opt-out in this browser the tool still works and nothing is reported", async ({ page }) => {
  test.setTimeout(240_000);
  const sent = await reports(page);
  await page.goto("/support#usage");
  await page.locator("#basic-choice").uncheck();
  await page.goto("/transcribe");
  const before = sent.length;
  await page.locator("#tx-file").setInputFiles(jfk);
  await expect(page.locator("#tx-output")).toHaveText(JFK, { timeout: 120_000 });
  await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/);
  await page.waitForTimeout(1500);
  expect(sent.length).toBe(before);
});

// The eighth waiting report is sent at once. The press that turns reports off must not be that
// one. Time stands still here, so what is waiting stays waiting; every fill level gets its turn.
const FILL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
for (const box of ["#usage-choice", "#basic-choice"]) for (const full of [false, true]) {
  test(`@site @telemetry pressing ${box} off sends nothing, however many reports wait${full ? ", also when the browser cannot save it" : ""}`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.clock.install();
    for (const waiting of FILL) {
      await page.context().unrouteAll({ behavior: "ignoreErrors" });
      const sent = await reports(page, () => 202, { detailed: true });
      // A new page each time: the same address with a # would keep the last one, storage failure included.
      await page.goto("about:blank");
      await page.clock.resume();
      await page.goto("/support#usage");
      const summary = page.locator("details.topic > summary").last();
      if (!await page.locator("#usage-choice").isChecked()) await page.locator("#usage-choice").check();
      // Load the click listeners, then send everything that is waiting.
      await expect(async () => {
        const had = sent.length;
        await summary.click();
        await page.clock.runFor(2000);
        await expect.poll(() => sent.length, { timeout: 1000 }).toBeGreaterThan(had);
      }).toPass({ timeout: 15_000 });
      // A few seconds on, well inside the visit's 30 minutes.
      await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 5000);
      const start = sent.length;
      for (let i = 0; i < waiting; i++) await summary.click();
      // Eight waiting reports are sent at once, so the fills below that send nothing yet.
      if (waiting < 8) expect(sent.length, waiting + " presses").toBe(start);
      else await expect.poll(() => sent.length, waiting + " presses").toBeGreaterThan(start);
      if (full) await page.evaluate(() => {
        Object.getPrototypeOf(localStorage).setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
        Object.getPrototypeOf(localStorage).removeItem = () => { throw new DOMException("Denied", "SecurityError"); };
      });
      const before = sent.length;
      await page.locator(box).click();
      await expect(page.locator(box)).not.toBeChecked();
      await page.clock.runFor(30_000);
      expect(sent.length, waiting + " presses before").toBe(before);
      await page.evaluate(() => localStorage.clear());
    }
  });
}

// The same press in a card, by either of its two switches.
for (const by of ["Turn off diagnostics", "Share tool use"]) {
  test(`@voice @telemetry @embedded turning a card's reports off with ${by} sends nothing, however many wait`, async ({ page, request }) => {
    test.setTimeout(240_000);
    await page.clock.install();
    const sent = [];
    await page.route(/\/api\/(panel-)?events$/, route => {
      intercepted.add(route.request());
      if (route.request().method() === "POST") sent.push(JSON.parse(route.request().postData()));
      return route.fulfill({ status: 202, body: "{}", headers: { "access-control-allow-origin": "*",
        "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type" } });
    });
    const card = await cardHost(page, request, "voice");
    await card.locator("#toolSwitch").click();
    await card.getByRole("button", { name: "Open ToolDrawer home library" }).click();
    await card.getByText("Device & privacy").click();
    const share = card.getByRole("checkbox", { name: /Share tool use/ });
    const details = card.locator("#td-panel-diagnostics");
    await details.locator("summary").click();
    // A button of the test's own, so a press fills the queue and changes nothing else.
    await share.evaluate(box => {
      const fill = document.createElement("button");
      fill.id = "fill";
      fill.textContent = "Fill";
      box.closest("label").after(fill);
    });
    for (const waiting of FILL) {
      await share.check();
      await page.clock.runFor(2000);
      // A few seconds on each time, well inside the ticket's life.
      await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 5000);
      const start = sent.length;
      for (let i = 0; i < waiting; i++) await card.locator("#fill").click();
      // Eight waiting reports are sent at once, so the fills below that send nothing yet.
      if (waiting < 8) expect(sent.length, waiting + " presses").toBe(start);
      else await expect.poll(() => sent.length, waiting + " presses").toBeGreaterThan(start);
      const before = sent.length;
      if (by === "Share tool use") await share.click();
      else await details.getByRole("button", { name: by }).click();
      await expect(share).not.toBeChecked();
      await page.clock.runFor(30_000);
      expect(sent.length, waiting + " presses before").toBe(before);
      await page.clock.resume();
    }
  });
}
