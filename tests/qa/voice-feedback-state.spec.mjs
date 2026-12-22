import { capture } from "./capture-metrics.mjs";
import { test, expect } from "./fixture.mjs";
import { validEvent } from "../../src/worker/observability.js";

// A "Helpful?" prompt belongs to exactly one take in one reporting visit.
// A deterministic local worker stands in for the model so each take is fast and
// offline. `hold` keeps a take generating until the test releases it.
const script = "The kettle clicked off in the empty kitchen.";

async function open(page, { optIn = true } = {}) {
  await page.addInitScript(optIn => {
    localStorage.setItem("td-sound", "off");
    localStorage.setItem("tooldrawer:voice-model", "small");
    if (optIn) localStorage.setItem("td-metrics-v1", "on");
    window.Worker = class extends Worker {
      constructor(url, options) {
        const stub = options?.name === "ToolDrawer inference";
        if (stub) url = URL.createObjectURL(new Blob([`
          let hold = false;
          const held = [];
          onmessage = ({ data }) => {
            if ("hold" in data) {
              hold = data.hold;
              if (!hold) for (const send of held.splice(0)) send();
              return;
            }
            const input = data.input;
            if (!input || input.prepare) return postMessage({ result: {} });
            const send = () => {
              const pcm = Int16Array.from({ length: 48000 }, (_, i) => Math.round(Math.sin(i / 11) * 14000));
              postMessage({ result: { audio: new Uint8Array(pcm.buffer), peaks: new Float32Array(500).fill(.3), sampling_rate: 24000 } });
            };
            if (hold) held.push(send);
            else setTimeout(send, 150);
          };
          postMessage({ started: true });
        `], { type: "text/javascript" }));
        super(url, options);
        if (stub) {
          window.inference = this;
          this.postMessage({ hold: !!window.holdTakes });
        }
      }
    };
  }, optIn);
  await page.goto("/voice#text=" + encodeURIComponent(script));
  await expect(page.locator("#v-reader")).toHaveText(script);
}

const hold = (page, on) => page.evaluate(on => {
  window.holdTakes = on;
  window.inference?.postMessage({ hold: on });
}, on);
const source = page => page.evaluate(() => window.player?.src || "");
const prompt = page => page.getByRole("group", { name: "Was this result helpful?" });
// The detailed (opted-in) visit ID. Website basic diagnostics keep a separate
// visit with epoch "basic" after an opt-out, which never links votes or runs.
const visit = page => page.evaluate(() => {
  const raw = sessionStorage.getItem("td-metrics-v1");
  try { return JSON.parse(raw)?.epoch === "basic" ? null : raw; } catch { return raw; }
});
const finished = events => events.filter(e => e.event === "run_finished" && e.tool === "voice" && e.action === "ready");
const votes = events => events.filter(e => e.event === "feedback");

// The take is applied and onResult has run in the same task that sets the new blob.
async function settled(page, before) {
  await page.waitForFunction(before => {
    const err = document.querySelector("#v-err");
    if (err && !err.hidden) throw Error(err.innerText);
    return player.src.startsWith("blob:") && player.src !== before;
  }, before, { timeout: 30_000 });
  return source(page);
}

async function speak(page) {
  const before = await source(page);
  await page.locator("#v-playBtn").click();
  return settled(page, before);
}

async function pick(page, name) {
  await page.locator(".voices summary").click();
  await page.getByRole("radio", { name: new RegExp("^" + name + ",") }).click();
  await expect(page.locator("#v-voiceMeta")).toHaveText(name);
}

test("@voice @telemetry feedback follows the take on screen across new and restored takes", async ({ page, context }) => {
  const events = await capture(context);
  await open(page);
  const ask = prompt(page);

  const a = await speak(page);
  await expect(ask.getByRole("button")).toHaveCount(2);
  await expect.poll(() => finished(events).length).toBe(1);
  const takeA = finished(events)[0];
  await ask.getByRole("button", { name: "Not helpful" }).click();
  await expect(ask).toContainText("Thanks");
  await expect.poll(() => votes(events).length).toBe(1);

  // A new take never inherits the answered prompt, and gets its own open one.
  await pick(page, "Bella");
  await expect(ask).toHaveCount(0);
  const b = await speak(page);
  expect(b).not.toBe(a);
  await expect(ask).toHaveCount(1);
  await expect(ask).not.toContainText("Thanks");
  await expect(ask.getByRole("button")).toHaveCount(2);
  await expect.poll(() => finished(events).length).toBe(2);
  expect(finished(events)[1].run).not.toBe(takeA.run);

  // Restoring the answered take drops B's open prompt, relinks A and does not ask about A twice.
  await pick(page, "Heart");
  await expect.poll(() => source(page)).toBe(a);
  await expect(ask).toHaveCount(0);
  await expect.poll(() => events.filter(e => e.event === "artifact").map(e => [e.action, e.run]))
    .toEqual([["restored", takeA.run]]);
  await page.waitForTimeout(700);
  expect(finished(events)).toHaveLength(2);
  expect(votes(events)).toEqual([expect.objectContaining({
    action: "unhelpful", tool: "voice", run: takeA.run, workflow: takeA.workflow, visit: takeA.visit,
  })]);
  for (const e of events) expect(validEvent(e), JSON.stringify(e)).toBe(true);
});

test("@voice @telemetry opting out in another tab withdraws the open prompt and old takes stay unlinked after opting back in", async ({ page, context }) => {
  const events = await capture(context);
  await open(page);
  const ask = prompt(page);

  const a = await speak(page);
  await expect(ask.getByRole("button")).toHaveCount(2);
  await expect.poll(() => finished(events).length).toBe(1);
  const takeA = finished(events)[0];

  const privacy = await context.newPage();
  await privacy.goto("/privacy#usage");
  const choice = privacy.locator("#usage-choice");
  await expect(choice).toBeChecked();
  await choice.uncheck();
  // No reload: the unanswered prompt disappears, so a later tap cannot send a vote.
  await expect(ask).toHaveCount(0);
  await expect.poll(() => visit(page)).toBeNull();
  await page.waitForTimeout(700);
  const count = events.length;

  await pick(page, "Bella");
  await speak(page);
  await expect(ask).toHaveCount(0);
  await page.waitForTimeout(700);
  expect(events).toHaveLength(count);

  // Opting back in starts a new visit without resurrecting a prompt or relinking A's run.
  await choice.check();
  await expect.poll(() => visit(page)).not.toBeNull();
  await expect(ask).toHaveCount(0);
  await pick(page, "Heart");
  await expect.poll(() => source(page)).toBe(a);
  await expect(ask).toHaveCount(0);

  await pick(page, "Nova");
  await speak(page);
  await ask.getByRole("button", { name: "Helpful", exact: true }).click();
  await expect(ask).toContainText("Thanks");
  await expect.poll(() => votes(events).length).toBe(1);
  const later = events.slice(count);
  const [takeC, ...extra] = finished(later);
  expect(extra).toEqual([]);
  expect(takeC.visit).not.toBe(takeA.visit);
  expect(later.every(e => e.visit === takeC.visit)).toBe(true);
  expect(later.filter(e => e.event === "artifact")).toEqual([]);
  expect(votes(events)).toEqual([expect.objectContaining({ action: "helpful", run: takeC.run, visit: takeC.visit })]);
  for (const e of events) expect(validEvent(e), JSON.stringify(e)).toBe(true);
});

// A take that started before opting in has no reported run to attach a vote to.
// The collector drops a run-less vote, so the page must not ask and then say "Thanks".
test("@voice @telemetry a take that finishes after opting in mid-generation does not ask for an unlinked vote", async ({ page, context }) => {
  const events = await capture(context);
  const privacy = await context.newPage();
  await privacy.goto("/privacy#usage");
  const choice = privacy.locator("#usage-choice");
  await expect(choice).not.toBeChecked();
  await open(page, { optIn: false });
  const ask = prompt(page);

  await hold(page, true);
  const before = await source(page);
  await page.locator("#v-playBtn").click();
  await expect(page.locator("#v-cancel")).toBeVisible();
  await choice.check();
  await expect.poll(() => visit(page)).not.toBeNull();
  await hold(page, false);
  await settled(page, before);
  await expect(ask).toHaveCount(0);

  // The next take in this visit is reported and asks normally.
  await pick(page, "Bella");
  await speak(page);
  await ask.getByRole("button", { name: "Helpful", exact: true }).click();
  await expect(ask).toContainText("Thanks");
  await expect.poll(() => votes(events).length).toBe(1);
  const [take, ...extra] = finished(events);
  expect(extra).toEqual([]);
  expect(votes(events)[0]).toMatchObject({ action: "helpful", run: take.run, visit: take.visit });
  for (const e of events) expect(validEvent(e), JSON.stringify(e)).toBe(true);
});
