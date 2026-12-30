// The check that runs before a model download: what it reads, what it decides, what it
// remembers and what people see. No browser, graphics card or download is used here.
import test from "node:test";
import assert from "node:assert/strict";
import { KEEP_MS, KEEP_UNSURE_MS, PROBE, checkDevice, detect, judge, probeGpuMemory, recall, rememberTry, size } from "../src/tools/device-check.js";
import { MODEL_NEEDS } from "../src/tools/model-needs.js";
import { TABLE_NEEDS } from "../src/tools/model-needs.generated.js";
import { modelNeeds, render } from "../scripts/model-needs.mjs";
import { models } from "../src/ui/model-note.js";
import { QUICK_VOICES } from "../src/tools/quick-voices.js";
import { downloadMB } from "../src/tools/model-storage.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { mountDrawer } from "../src/tools/studio.js";
import { deviceOffer } from "../src/ui/components/device-offer.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import { Element, read, readJson } from "./helpers.mjs";
import { createVoiceHarness, flush } from "./voice-harness.mjs";
import { checkReports } from "./reports.mjs";

const MiB = 1024 ** 2;
const windows = { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/160.0.0.0", platform: "Win32", maxTouchPoints: 0, deviceMemory: 8, hardwareConcurrency: 12 };
const safariMac = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.3 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 0, hardwareConcurrency: 8 };
const iphone = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)", platform: "iPhone", maxTouchPoints: 5, hardwareConcurrency: 6 };

/** A graphics card that has `freeMB` to give. `hang` never finishes a step, `lose` drops the device. */
function card({ freeMB = Infinity, limitMB = 4096, f16 = true, info = { vendor: "nvidia" }, hang, lose } = {}) {
  const log = { adapters: 0, live: 0, made: 0, destroyed: 0 };
  const gpu = {
    log,
    async requestAdapter() {
      log.adapters++;
      return {
        info, features: new Set(f16 ? ["shader-f16"] : []),
        limits: { maxBufferSize: limitMB * MiB, maxStorageBufferBindingSize: limitMB * MiB },
        async requestDevice() {
          let full = false, drop;
          const lost = new Promise(resolve => { drop = resolve; }), scopes = [];
          return {
            lost, destroy() { log.destroyed++; },
            pushErrorScope: kind => scopes.push(kind),
            popErrorScope: async () => scopes.pop() === "out-of-memory" && full ? { message: "full" } : null,
            createBuffer({ size: bytes }) {
              log.made++;
              if ((log.live + bytes) / MiB > freeMB) full = true;
              if (lose) drop({ reason: "unknown" });
              log.live += bytes;
              return { destroy() { log.live -= bytes; } };
            },
            createCommandEncoder: () => ({ clearBuffer() {}, finish() {} }),
            queue: { submit() {}, onSubmittedWorkDone: () => hang || lose ? new Promise(() => {}) : Promise.resolve() },
          };
        },
      };
    },
  };
  return gpu;
}
function browser(navigator = windows, { gpu, roomGB = 200, store = new Map(), ...more } = {}) {
  return {
    crossOriginIsolated: true,
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    navigator: { ...navigator, ...(gpu && { gpu }), storage: { estimate: async () => ({ quota: roomGB * 1e9 + 5e6, usage: 5e6 }) }, ...more },
    store,
  };
}
// Made-up models. `measured` has a real peak, `estimated` does not.
const measured = { key: "measured", name: "a model", downloadMB: 600, peakMB: 1500, threads: 4 };
const estimated = { ...measured, key: "estimated", peakMB: undefined, estimatedPeakMB: 1500, phone: "probe" };
const drawing = { key: "drawing", name: "a picture model", downloadMB: 4000, peakMB: 3000, gpu: true, bindingMB: 768, gpuMB: 1024, mustStore: true, computer: true };
const facts = { os: "windows", handheld: false, appleSilicon: false, memoryGB: 8, threads: 12, isolated: true, slow: false, roomMB: 200_000, battery: null, saved: false,
  gpu: { state: "ok", f16: true, bufferMB: 4096, bindingMB: 4096 } };
const says = (needs, more) => { const { verdict, why } = judge(needs, { ...facts, ...more }); return verdict + " " + why; };

test("the decision table in docs/device-check-spec.md", () => {
  const rows = [
    ["pass ok", measured, {}],
    ["pass ok", measured, { memoryGB: null }], // Safari and Firefox do not tell
    ["pass ok", measured, { memoryGB: 4 }],
    ["borderline memory", { ...measured, peakMB: 2500 }, { memoryGB: 4 }],
    ["fail memory", { ...measured, peakMB: 3500 }, { memoryGB: 4 }],
    ["borderline memory", { ...estimated, estimatedPeakMB: 3500 }, { memoryGB: 4 }], // the same 3.5 GB, but an estimate
    ["borderline memory", { ...estimated, estimatedPeakMB: 90_000 }, { memoryGB: 4 }],
    ["pass ok", { ...estimated, estimatedPeakMB: undefined, downloadMB: 5000 }, { memoryGB: 4 }], // no figure, no finding
    ["borderline memory_unknown", { ...measured, peakMB: 9000 }, { memoryGB: 8 }], // 8 can mean 64
    ["pass ok", { ...measured, peakMB: 9000 }, { memoryGB: 32 }],
    ["pass ok", { ...measured, peakMB: 4096 }, { memoryGB: null }],
    ["borderline memory_unknown", { ...measured, peakMB: 4097 }, { memoryGB: null }],
    ["fail phone", measured, { handheld: true }],
    ["borderline phone", estimated, { handheld: true }],
    ["pass ok", { ...estimated, phone: "try" }, { handheld: true }],
    ["pass ok", { ...estimated, phone: "try" }, { handheld: true, memoryGB: null }], // an iPhone does not tell
    ["borderline phone", { ...estimated, phone: "try" }, { handheld: true, memoryGB: 4 }],
    ["fail phone", { ...measured, phone: "try" }, { handheld: true }], // a measurement beats the table's guess
    ["borderline phone", { ...measured, peakMB: 700 }, { handheld: true }],
    ["pass ok", { ...measured, peakMB: 500 }, { handheld: true }],
    ["fail computer", drawing, { handheld: true }],
    ["fail browser", { ...measured, runsHere: () => false, elsewhere: "Use another." }, {}],
    ["pass ok", drawing, {}],
    ["fail gpu", drawing, { gpu: { state: "none" } }],
    ["fail gpu", drawing, { gpu: { state: "software" } }],
    ["borderline gpu_unknown", drawing, { gpu: { state: "unsure" } }],
    ["fail gpu_limit", drawing, { gpu: { ...facts.gpu, bindingMB: 128 } }],
    ["fail gpu_f16", { ...drawing, f16: true }, { gpu: { ...facts.gpu, f16: false } }],
    ["fail gpu_memory", drawing, { gpu: { ...facts.gpu, probe: { state: "full", okMB: 512 } } }],
    ["pass ok", drawing, { gpu: { ...facts.gpu, probe: { state: "unsure", okMB: 256 } } }],
    ["fail space", drawing, { roomMB: 3000 }],
    ["borderline space", measured, { roomMB: 300 }],
    ["pass ok", measured, { roomMB: 300, saved: true }],
    ["pass ok", drawing, { roomMB: null }],
    ["borderline slow", measured, { threads: 2 }],
    ["borderline slow", measured, { isolated: false }],
    ["pass ok", measured, { threads: null }],
    ["borderline connection", measured, { slow: true }],
    ["pass ok", measured, { slow: true, saved: true }],
  ];
  assert.deepEqual(rows.map(([, needs, more]) => says(needs, more)), rows.map(([want]) => want));
});

test("the worst finding speaks, and the others are kept", () => {
  const result = judge(drawing, { ...facts, slow: true, roomMB: 100, gpu: { state: "unsure" } });
  assert.equal(result.why, "space");
  assert.deepEqual(result.all, ["gpu_unknown", "space", "connection"]);
});

test("a smaller model is offered only when it fits better", () => {
  const small = { ...measured, key: "small", downloadMB: 200, peakMB: 500 }, middle = { ...small, key: "middle", peakMB: 2500 };
  const big = { ...measured, peakMB: 3500, smaller: [middle, small, { ...small, key: "smallest" }] };
  assert.equal(judge(big, facts).smaller, undefined, "nothing to offer when the first choice passes");
  assert.equal(judge(big, { ...facts, memoryGB: 4 }).smaller.needs.key, "small", "the first of those that pass");
  assert.equal(judge({ ...big, smaller: [middle] }, { ...facts, memoryGB: 4 }).smaller.verdict, "borderline", "better than a fail");
  assert.equal(judge({ ...big, smaller: [big] }, { ...facts, memoryGB: 4, gpu: null }).smaller, undefined);
});

test("detection keeps what a browser hides apart from zero", async () => {
  const mac = await detect({ scope: browser(safariMac) });
  assert.deepEqual([mac.os, mac.memoryGB, mac.appleSilicon, mac.battery, mac.gpu, mac.isolated], ["mac", null, null, null, null, true]);
  const chrome = await detect({ scope: browser({ ...safariMac, deviceMemory: 32 }, { userAgentData: { getHighEntropyValues: async () => ({ architecture: "arm" }) } }) });
  assert.deepEqual([chrome.appleSilicon, chrome.memoryGB], [true, 32]);
  const viaCard = await detect({ gpu: true, scope: browser(safariMac, { gpu: card({ info: { vendor: "apple" } }) }) });
  assert.equal(viaCard.appleSilicon, true);
  assert.deepEqual([(await detect({ scope: browser(iphone) })).os, (await detect({ scope: browser({ ...safariMac, maxTouchPoints: 5 }) })).os], ["ios", "ios"]);
  const masked = browser(windows, { storage: { estimate: async () => ({ quota: 10 * 1024 ** 3 + 7, usage: 7 }) } });
  assert.equal((await detect({ scope: masked })).roomMB, null, "Chrome's stand-in for free space is not an answer");
  const powered = browser(windows, { getBattery: async () => ({ level: 0.1, charging: false }) });
  assert.equal(judge(measured, { ...await detect({ scope: powered }), saved: false }).note, "Your battery is low. Plug in first.");
});

test("a browser that refuses or never answers does not break or hold up the check", async () => {
  const refuses = () => { throw new Error("no"); }, silent = () => new Promise(() => {});
  for (const answer of [refuses, silent, async () => refuses()]) {
    const result = await checkDevice(measured, { scope: browser(windows, { storage: { estimate: answer }, getBattery: answer }) });
    assert.deepEqual([result.verdict, result.facts.roomMB, result.facts.battery], ["pass", null, null]);
  }
  assert.equal((await checkDevice(measured, { scope: {} })).verdict, "pass", "a broken check never takes a tool away");
});

test("the probe stops at the target, a full card, a lost card or the deadline, and frees everything", async () => {
  const run = async (options, target = 1024, settings) => {
    const gpu = card(options), result = await probeGpuMemory(gpu, target, settings);
    assert.equal(gpu.log.live, 0, "every buffer is freed");
    assert.ok(gpu.log.destroyed > 0, "the device is destroyed");
    return { ...result, made: gpu.log.made };
  };
  assert.deepEqual(await run({}), { state: "ok", okMB: 1024, made: 4 });
  assert.deepEqual(await run({}, 90_000), { state: "ok", okMB: PROBE.capMB, made: 4 });
  assert.deepEqual(await run({}, 300), { state: "ok", okMB: 300, made: 2 });
  assert.deepEqual(await run({ freeMB: 600 }), { state: "full", okMB: 512, made: 3 });
  assert.deepEqual(await run({ lose: true }), { state: "lost", okMB: 0, made: 1 });
  assert.deepEqual(await run({ hang: true }, 1024, { ...PROBE, ms: 20 }), { state: "unsure", okMB: 0, made: 1 });
  assert.deepEqual(await probeGpuMemory({ requestAdapter: async () => { throw new Error("no"); } }, 512), { state: "unsure", okMB: 0 });
});

test("a device that arrives after the deadline is destroyed", async () => {
  const gpu = card();
  let deliver;
  const real = await gpu.requestAdapter();
  const late = { requestAdapter: async () => ({ requestDevice: () => new Promise(resolve => { deliver = () => real.requestDevice().then(resolve); }) }) };
  assert.equal((await probeGpuMemory(late, 512, { ...PROBE, ms: 10 })).state, "unsure");
  await deliver();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([gpu.log.destroyed, gpu.log.made], [1, 0]);
});

test("the probe never runs on a phone, a computer short of memory or for a model without graphics", async () => {
  const asked = async (needs, navigator) => { const gpu = card(); await checkDevice(needs, { scope: browser(navigator, { gpu }) }); return gpu.log.made; };
  const anywhere = { ...drawing, computer: false, peakMB: 500 };
  assert.deepEqual([await asked(anywhere, windows), await asked(anywhere, iphone), await asked(anywhere, { ...windows, deviceMemory: 4 }), await asked(measured, windows),
    await asked(anywhere, safariMac)], [4, 0, 0, 0, 4], "a computer that does not tell its memory is not short of it");
});

test("the graphics answer is remembered, and forgotten when the device changes or time passes", async () => {
  const store = new Map(), start = 1_800_000_000_000;
  const visit = async (now, navigator = windows, options = {}, more = {}) => {
    const gpu = card(options), result = await checkDevice(drawing, { scope: browser(navigator, { gpu, store }), now, ...more });
    return [result.verdict, gpu.log.adapters > 0];
  };
  assert.deepEqual(await visit(start), ["pass", true]);
  assert.deepEqual(await visit(start + KEEP_MS - 1), ["pass", false]);
  assert.deepEqual(await visit(start + 1, windows, {}, { again: true }), ["pass", true], "Check again asks again");
  assert.deepEqual(await visit(start + 2, { ...windows, userAgent: windows.userAgent.replace("160", "161") }), ["pass", true], "a new browser version");
  store.clear();
  assert.deepEqual(await visit(start, windows, { freeMB: 300 }), ["fail", true]);
  assert.deepEqual(await visit(start + KEEP_UNSURE_MS - 1), ["fail", false]);
  assert.deepEqual(await visit(start + KEEP_UNSURE_MS + 1), ["pass", true], "bad news is asked again after a day");
  assert.deepEqual(await visit(start + 2 * KEEP_MS), ["pass", true]);
  assert.doesNotMatch([...store.values()].join(), /roomMB|battery/, "what changes by the hour is not kept");
});

test("blocked or damaged storage only means asking again", async () => {
  const blocked = browser(windows, { gpu: card() });
  blocked.localStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal((await checkDevice(drawing, { scope: blocked })).verdict, "pass");
  for (const text of ["{", "null", "[]", '{"of":1}']) assert.deepEqual(recall(browser(windows, { store: new Map([["td-device-v1", text]]) }), 5).tried, []);
});

test("the wired tool has an entry, and its size is the one people are told", () => {
  const needs = MODEL_NEEDS["edit-video"];
  assert.equal(needs.downloadMB, downloadMB["edit-video"]);
  assert.equal(size(needs.downloadMB), DRAWERS.find(d => d.id === "edit-video").size);
  assert.deepEqual([size(999.2), size(1450), size(4000)], ["1 GB", "1.5 GB", "4 GB"]);
});

test("the numbers are the ones in data/model-requirements.json", () => {
  assert.equal(read("src/tools/model-needs.generated.js"), render(), "Run: node scripts/model-needs.mjs");
  const { modelNeeds: table } = readJson("data/model-requirements.json");
  for (const [key, needs] of Object.entries(MODEL_NEEDS)) {
    assert.deepEqual([needs.key, needs.tool, needs.downloadMB, needs.estimatedPeakMB, needs.peakMB],
      [key, table[key].tool, downloadMB[key], table[key].estimatedPeakMB, undefined], "nobody has measured " + key + ", so it may only warn");
    if (needs.repo) assert.equal(needs.repo, models[key].repo);
    for (const other of needs.smaller ?? []) {
      assert.ok(other.name && other.downloadMB < needs.downloadMB && other.tool === needs.tool, key + " offers " + other.key);
      assert.ok(other.name.endsWith(QUICK_VOICES.find(v => v.quick === other.key).name), "the key names the voice it switches to");
    }
  }
  assert.deepEqual(MODEL_NEEDS.kokoro.smaller.map(n => n.key), ["kitten08", "kitten"]);
  assert.equal(MODEL_NEEDS["edit-video"].smaller, undefined, "there is no smaller video editor");
  assert.deepEqual(Object.keys(TABLE_NEEDS).sort(), Object.keys(downloadMB).sort());
});

test("an estimate cannot pass for a measurement on its way out of the table", () => {
  const table = (more, models = {}) => ({ modelNeeds: { a: { key: "a", tool: "t", downloadMB: 5, estimatedPeakMB: 90, evidence: {}, ...more }, b: { key: "b", tool: "other", downloadMB: 1, estimatedPeakMB: 9 } },
    models: { a: { tiers: { phone8: "try" }, ...models }, b: { tiers: { phone8: "try" } } }, tools: {} });
  assert.throws(() => modelNeeds(table({ peakMB: 90, evidence: { peakMB: "estimated" } })), /must be measured/);
  assert.throws(() => modelNeeds(table({ peakMB: 90 })), /must be measured/);
  assert.throws(() => modelNeeds(table({ estimatedPeakMB: undefined })), /no peakMB/);
  assert.equal(modelNeeds(table({ peakMB: 90, evidence: { peakMB: "measured" } })).a.peakMB, 90);
  assert.equal(modelNeeds(table({}, { fallbacks: ["b", "preview"] })).a.smaller, undefined, "another tool's model and an unknown key are not offers");
});

// ---- What people see ----

function page(t) {
  const before = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: {
    createElement: tag => new Element(tag), body: new Element("body"), hasFocus: () => false, querySelector: () => null } });
  t.after(() => before ? Object.defineProperty(globalThis, "document", before) : delete globalThis.document);
}
const labels = node => node.querySelectorAll("button").map(b => b.textContent);

test("each outcome shows a plain reason and its own keys, with free choices before Pro", t => {
  page(t);
  const pressed = [], on = { control: id => pressed.push(id), try() {}, again() {}, smaller() {} };
  const show = (needs, more) => deviceOffer(needs, judge(needs, { ...facts, ...more }), on);
  const pass = show(measured);
  assert.equal(pass.textContent, "Your device can run this for free. The first time, it downloads 600 MB.");
  assert.deepEqual(labels(pass), []);
  const warned = show(estimated, { handheld: true });
  assert.deepEqual(labels(warned), ["Try anyway"]);
  assert.match(warned.textContent, /^We estimate it needs about 1\.5 GB of memory/);
  assert.match(show(measured, { handheld: true }).textContent, /^It needs about 1\.5 GB of memory/);
  assert.deepEqual(labels(show(measured, { roomMB: 300 })), ["Check again", "Try anyway"]);
  const small = { ...measured, name: "a smaller model", downloadMB: 200, peakMB: 500 };
  const fail = show({ ...measured, smaller: [small] }, { handheld: true });
  assert.deepEqual(labels(fail), ["Use a smaller model (200 MB)", "Use Pro in the cloud"]);
  assert.match(fail.textContent, /It isn't open\./, "it says so before any press");
  fail.querySelectorAll("button").at(-1).click();
  assert.match(fail.textContent, /Nothing was sent and there's nothing to pay/);
  show(measured, { roomMB: 300 }).querySelectorAll("button")[0].click();
  assert.deepEqual(pressed, ["studio.retry"]);
  assert.ok(CONTROL_SET.has("studio.retry"));
});

function tool(t, { search = "?td_device_check=1", navigator = windows, codecs = true, store = new Map() } = {}) {
  checkReports(t, "edit-video");
  page(t);
  const scope = browser(navigator, { store });
  const names = { __SITE_BUILD__: true, location: { search, origin: "https://tooldrawer.app" }, navigator: scope.navigator, localStorage: scope.localStorage,
    crossOriginIsolated: true, caches: { has: async () => false },
    ...Object.fromEntries(["VideoDecoder", "VideoEncoder", "AudioDecoder", "AudioEncoder"].map(n => [n, codecs ? class {} : undefined])) };
  const before = Object.keys(names).map(n => [n, Object.getOwnPropertyDescriptor(globalThis, n)]);
  for (const n in names) Object.defineProperty(globalThis, n, { configurable: true, writable: true, value: names[n] });
  // The panel looks for leftover videos after a minute. Don't keep the test open for that.
  const later = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...more) => ms === 60_000 ? 0 : later(fn, ms, ...more));
  const container = new Element("main"), downloads = t.mock.method(globalThis, "fetch", async () => { throw new TypeError("offline"); });
  const drawer = mountDrawer(DRAWERS.find(d => d.id === "edit-video"), {
    container, isStandalone: () => true, isConnected: () => false, onStatus() {}, browserLink: () => new Element("a") });
  t.after(() => {
    drawer.dispose();
    for (const [n, own] of before) own ? Object.defineProperty(globalThis, n, own) : delete globalThis[n];
  });
  drawer.onActivate();
  const button = label => container.querySelectorAll("button").find(b => b.textContent === label);
  const settle = async () => { for (let i = 0; i < 100 && !container.querySelector(".device-offer"); i++) await new Promise(r => setTimeout(r, 5)); };
  return { drawer, container, downloads, button, settle, store, offer: () => container.querySelector(".device-offer"), hero: container.querySelector(".pick"), picker: container.querySelector("input") };
}

test("Remove Fillers & Pauses: a capable computer sees one line and keeps its usual start", async t => {
  const { settle, offer, hero, picker } = tool(t);
  await settle();
  assert.equal(offer().textContent, "Your device can run this for free. The first time, it downloads 580 MB.");
  hero.click();
  assert.deepEqual([hero.hidden, picker.clicks], [false, 1]);
});

test("Remove Fillers & Pauses: a warned phone downloads nothing until Try anyway, and is not asked twice", async t => {
  const store = new Map();
  const { drawer, settle, offer, hero, picker, button, downloads } = tool(t, { navigator: iphone, store });
  // A video dropped before the check has finished waits for it.
  drawer.acceptFiles([new File(["x"], "garden.mp4")]);
  await settle();
  await new Promise(r => setTimeout(r, 5));
  assert.match(offer().textContent, /may close the page/);
  assert.ok(!offer().className.includes("studio"), "the shell around it already gives its look");
  assert.deepEqual([hero.hidden, drawer.modelBusy, downloads.mock.callCount()], [true, false, 0]);
  button("Try anyway").click();
  assert.deepEqual([offer(), hero.hidden], [null, false]);
  hero.click();
  assert.equal(picker.clicks, 1);
  assert.deepEqual(recall(browser(iphone, { store })).tried, ["edit-video"]);
  const next = await checkDevice(MODEL_NEEDS["edit-video"], { scope: browser(iphone, { store }) });
  assert.deepEqual([next.verdict, next.tried], ["borderline", true]);
});

test("Remove Fillers & Pauses: a warned device can still open the sample, and its own video still waits", async t => {
  const { drawer, container, settle, offer, hero, button, downloads } = tool(t, { navigator: iphone });
  await settle();
  const sample = button("Try a sample"), face = hero.parentElement, message = offer();
  assert.deepEqual([hero.hidden, sample.hidden, drawer.modelBusy], [true, false, false]);
  sample.click();
  assert.equal(drawer.modelBusy, true, "the sample opens");
  for (let i = 0; i < 200 && drawer.modelBusy; i++) await new Promise(r => setTimeout(r, 5));
  const asked = downloads.mock.calls.map(call => String(call.arguments[0]?.url ?? call.arguments[0]));
  assert.ok(asked.length && asked.every(url => /\/examples\//.test(url)), "it asks for its own sound and picture only: " + asked);
  assert.ok(offer(), "the warning is still there for a video of their own");
  // With the sample open, the first screen and the message in it are out of sight.
  face.hidden = true;
  drawer.acceptFiles([new File(["x"], "garden.mp4")]);
  assert.equal(drawer.modelBusy, false, "their own video waits for a choice");
  assert.equal(offer(), message);
  assert.notEqual(message.parentElement, face, "and the message comes out to where they are");
  assert.equal(downloads.mock.callCount(), asked.length);
  button("Try anyway").click();
  assert.equal(container.querySelector(".device-offer"), null);
});

test("Remove Fillers & Pauses: a browser that cannot edit video hears the free fix and the Pro placeholder", async t => {
  const { settle, offer, hero, button, downloads } = tool(t, { codecs: false });
  await settle();
  assert.match(offer().textContent, /^This browser can't edit video\. Chrome on a computer can, for free\./);
  assert.ok(button("Use Pro in the cloud"));
  assert.equal(button("Try a sample").hidden, true, "it could not show the sample either");
  assert.deepEqual([hero.hidden, downloads.mock.callCount()], [true, 0]);
});

test("without the preview address the tool is exactly as before", async t => {
  const { container, hero, store } = tool(t, { search: "", navigator: iphone });
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual([container.querySelector(".device-offer"), hero.hidden, store.size], [null, false, 0]);
});

function voicePage(t, navigator, search = "?td_device_check=1") {
  const scope = browser(navigator), work = [];
  const names = { __SITE_BUILD__: true, localStorage: scope.localStorage, crossOriginIsolated: true, caches: { has: async () => false } };
  const before = Object.keys(names).map(n => [n, Object.getOwnPropertyDescriptor(globalThis, n)]);
  for (const n in names) Object.defineProperty(globalThis, n, { configurable: true, writable: true, value: names[n] });
  const { container, tool, cleanup } = createVoiceHarness(t, { search, workerBehavior(worker, { input }) {
    work.push(input);
    worker.onmessage({ data: { result: input.prepare ? {} : { audio: new Uint8Array(48000), peaks: new Float32Array(100).fill(0.4), sampling_rate: 24000 } } });
  } });
  Object.assign(globalThis.navigator, scope.navigator);
  t.after(() => {
    cleanup();
    for (const [n, own] of before) own ? Object.defineProperty(globalThis, n, own) : delete globalThis[n];
  });
  const find = name => container.querySelectorAll("button").find(b => b.textContent === name);
  const settle = async done => { for (let i = 0; i < 100 && !done(); i++) await new Promise(r => setTimeout(r, 5)); await flush(); };
  return { container, tool, work, find, settle, offer: () => container.querySelector(".device-offer"),
    load: () => tool.preloadModel(() => {}, new AbortController().signal), voice: () => container.querySelector("#v-voiceMeta") };
}
const smallPhone = { userAgent: "Mozilla/5.0 (Linux; Android 16; K) Chrome/160.0.0.0 Mobile Safari/537.36", platform: "Linux armv81", maxTouchPoints: 5, deviceMemory: 4, hardwareConcurrency: 8 };

test("Text to Speech: a phone short of memory loads nothing, and is offered a smaller voice that fits", async t => {
  const { container, tool, work, find, settle, offer, load, voice } = voicePage(t, smallPhone);
  tool.onActivate();
  await settle(offer);
  assert.match(offer().textContent, /^We estimate it needs about 950 MB of memory/);
  assert.ok(offer().classList.contains("studio"), "this panel has no file-tool shell, so the message brings its look");
  assert.ok(find("Try anyway"));
  assert.equal(await load(), undefined);
  assert.equal(work.length, 0, "opening the page loads no model");
  assert.equal(container.querySelector("#v-playBtn").hidden, false, "the recorded samples need no model, so Play stays");
  find("Use a smaller voice, Luna (28 MB)").click();
  await settle(() => /28 MB/.test(offer()?.textContent));
  assert.deepEqual([voice().textContent, voice().dataset.engine], ["Luna", "kitten08"]);
  assert.equal(offer().textContent, "Your device can run this for free. The first time, it downloads 28 MB.");
  await load();
  assert.deepEqual(work.map(input => input.quick), ["kitten08"], "only the smaller model loads");
});

test("Text to Speech: Play waits for a choice too, and Try anyway keeps the voice", async t => {
  const { container, tool, work, find, settle, offer, voice } = voicePage(t, smallPhone);
  tool.onActivate();
  await settle(offer);
  container.querySelector("#v-editBtn").click();
  const editor = container.querySelector("#v-editor");
  editor.value = "Hello from the garden.";
  editor.dispatchEvent({ type: "input" });
  const play = container.querySelector("#v-playBtn");
  play.click();
  await settle(() => false);
  assert.deepEqual([work.length, play.disabled], [0, false]);
  assert.ok(offer());
  find("Try anyway").click();
  assert.equal(offer(), null);
  play.click();
  await settle(() => work.length > 1);
  assert.equal(voice().dataset.engine, "kokoro");
  assert.ok(work[0].prepare && !work[0].quick, "it loads the model that was chosen");
});

test("Text to Speech: without the preview address nothing is asked", async t => {
  const { tool, work, offer, load } = voicePage(t, smallPhone, "");
  tool.onActivate();
  await load();
  assert.deepEqual([offer(), work.length], [null, 1]);
});

test("remembering a choice twice keeps it once", () => {
  const scope = browser();
  rememberTry("edit-video", scope);
  rememberTry("edit-video", scope);
  assert.deepEqual(recall(scope).tried, ["edit-video"]);
});
