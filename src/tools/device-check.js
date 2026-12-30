// Can this device run a model for free? Asked before any of the model downloads.
// docs/device-check-spec.md has the decision table and what browsers hide.
//
// `detect` reads what the browser will tell, `judge` compares that with one entry
// from model-needs.js, and `checkDevice` does both and remembers the slow part.
// Nothing here downloads, leaves the device or throws. If the check itself breaks,
// the answer is "pass", so a bug here cannot take a working tool away from anyone.
import { gpuVendor, requestAdapterOnce } from "../telemetry/capabilities.js";
import { handheld, slowConnection } from "./device.js";
import { softwareGpu } from "./software-gpu.js";

const MiB = 1024 ** 2, GiB = 1024 ** 3;
const safe = fn => { try { return fn(); } catch { return undefined; } };
// An embedded page can leave a promise from the browser pending forever.
const within = (ms, work) => {
  let timer;
  return Promise.race([
    Promise.resolve(safe(work)).catch(() => undefined),
    new Promise(resolve => { timer = setTimeout(resolve, ms); }),
  ]).finally(() => clearTimeout(timer));
};
/** Sizes as people read them: 580 MB, 1.5 GB. */
export const size = mb => Math.ceil(mb) < 1000 ? Math.ceil(mb) + " MB" : Math.round(mb / 100) / 10 + " GB";

// ---- What the browser tells ----

function system(n) {
  const agent = String(n?.userAgent ?? "") + " " + String(n?.platform ?? "");
  if (/Android/.test(agent)) return "android";
  // An iPad calls itself a Mac.
  if (handheld(n)) return "ios";
  return /Mac/.test(agent) ? "mac" : /Win/.test(agent) ? "windows" : /Linux|X11|CrOS/.test(agent) ? "linux" : "other";
}

async function storageRoom(n) {
  const { quota, usage } = await within(1000, () => n.storage?.estimate?.()) ?? {};
  if (!(quota >= 0) || !(usage >= 0)) return null;
  // Chrome can answer "usage plus exactly 10 GiB" whatever the disk holds.
  if (quota - usage === 10 * GiB) return null;
  return Math.max(0, quota - usage) / 1e6;
}

async function graphics(n, tool) {
  if (!n?.gpu) return { state: "none" };
  let found;
  try { found = await requestAdapterOnce(n.gpu, { tool }); } catch { return { state: "unsure" }; }
  const { adapter, probe } = found;
  if (!adapter) return { state: probe === "timeout" ? "unsure" : "none" };
  if (softwareGpu(adapter)) return { state: "software" };
  return {
    state: "ok",
    vendor: safe(() => gpuVendor(adapter.info)) ?? "other",
    f16: !!safe(() => adapter.features.has("shader-f16")),
    bufferMB: Math.floor((adapter.limits?.maxBufferSize ?? 0) / MiB),
    bindingMB: Math.floor((adapter.limits?.maxStorageBufferBindingSize ?? 0) / MiB),
  };
}

/**
 * Everything the browser reveals. A null means it did not say, never zero.
 * `gpu` asks for the graphics card too, which costs up to 1.5 seconds. `known` is
 * a remembered answer to use in place of asking again.
 */
export async function detect({ scope = globalThis, gpu = false, tool, known } = {}) {
  const n = scope.navigator, os = system(n);
  const [roomMB, battery, arch, card] = await Promise.all([
    storageRoom(n),
    within(500, () => n.getBattery?.()),
    os === "mac" ? within(500, () => n.userAgentData?.getHighEntropyValues?.(["architecture"])) : undefined,
    known ?? (gpu ? graphics(n, tool) : null),
  ]);
  const chip = arch?.architecture, vendor = card?.vendor;
  return {
    os, handheld: handheld(n),
    // Safari never says which kind of Mac this is, except through the graphics card.
    appleSilicon: os !== "mac" ? false : chip === "arm" || vendor === "apple" ? true : chip || vendor ? false : null,
    // A rounded hint with a ceiling: 8 can mean 8 or 64. Only Chromium gives it.
    memoryGB: n?.deviceMemory > 0 ? n.deviceMemory : null,
    threads: n?.hardwareConcurrency > 0 ? n.hardwareConcurrency : null,
    isolated: scope.crossOriginIsolated === true,
    slow: slowConnection(n?.connection ?? null),
    // The most this site may keep. It comes from the size of the disk, so it can
    // show too little room but never proves that the disk has enough.
    roomMB,
    battery: battery ? { level: battery.level, charging: battery.charging } : null,
    gpu: card,
  };
}

// ---- The optional graphics memory probe ----

export const PROBE = { stepMB: 256, capMB: 1024, ms: 3000 };

/**
 * Fills graphics buffers one step at a time until `targetMB`, a refusal or the
 * deadline, then frees them all. It shows a card with too little to give. It
 * cannot show that a card has enough: systems lend memory they do not have.
 */
export async function probeGpuMemory(gpu, targetMB, { stepMB, capMB, ms } = PROBE) {
  const target = Math.min(targetMB, capMB), buffers = [];
  let device, timer, okMB = 0, over = false;
  const free = () => {
    for (const buffer of buffers.splice(0)) safe(() => buffer.destroy());
    safe(() => device?.destroy());
  };
  const fill = async () => {
    // An adapter gives one device only, so the page's shared one stays untouched.
    const adapter = await gpu.requestAdapter();
    if (over || !adapter) return "unsure";
    device = await adapter.requestDevice();
    if (over) { free(); return "unsure"; }
    const lost = device.lost.then(() => "lost");
    const step = async bytes => {
      device.pushErrorScope("out-of-memory");
      device.pushErrorScope("validation");
      const buffer = device.createBuffer({ size: bytes, usage: 0x0088 }); // STORAGE | COPY_DST
      buffers.push(buffer);
      // Some systems hand out memory only once something is written to it.
      const encoder = device.createCommandEncoder();
      encoder.clearBuffer(buffer);
      device.queue.submit([encoder.finish()]);
      const invalid = await device.popErrorScope(), full = await device.popErrorScope();
      if (full) return "full";
      if (invalid) return "unsure";
      await device.queue.onSubmittedWorkDone();
    };
    while (!over && okMB < target) {
      const mb = Math.min(stepMB, target - okMB);
      const stop = await Promise.race([step(mb * MiB), lost]);
      if (stop) return stop;
      if (!over) okMB += mb;
    }
    return "ok";
  };
  try {
    const state = await Promise.race([
      fill().catch(() => "unsure"),
      new Promise(resolve => { timer = setTimeout(resolve, ms, "unsure"); }),
    ]);
    return { state, okMB };
  } finally {
    over = true;
    clearTimeout(timer);
    free();
  }
}

// ---- The decision ----

const RANK = { pass: 0, borderline: 1, fail: 2 };
// What one page may use before the browser closes it. On a phone, about where
// iPhone Safari does (docs/open-model-strategy.md). On a computer, half of what the
// browser says there is. A computer that does not say is treated as one with 8 GB.
const PHONE_MB = 800, UNKNOWN_GB = 8;

function memory(needs, facts) {
  const measured = needs.peakMB, peak = measured ?? needs.estimatedPeakMB, gb = facts.memoryGB;
  // Nobody has put a number on it, so there is nothing to say.
  if (!peak) return;
  const wants = `${measured ? "It needs" : "We estimate it needs"} about ${size(peak)} of memory`;
  // An estimate may warn someone. Only a measurement may turn them away.
  const no = measured ? "fail" : "borderline";
  if (facts.handheld) {
    // The table expects a phone with 8 GB to manage this one. Its estimate leaves room to spare.
    if (peak <= PHONE_MB * 0.75 || !measured && needs.phone === "try" && (gb ?? UNKNOWN_GB) >= 8) return;
    return { level: peak > PHONE_MB ? no : "borderline", why: "phone",
      reason: `${wants}, and a phone or tablet may close the page before that.` };
  }
  if (peak <= (gb ?? UNKNOWN_GB) * 1024 / 2) return;
  // 8 and above are ceilings in some browsers, so they can only mean "not sure".
  if (gb && gb < 8) return { level: peak > gb * 1024 * 0.75 ? no : "borderline", why: "memory",
    reason: `${wants}, and this computer has about ${gb} GB for everything.` };
  return { level: "borderline", why: "memory_unknown", reason: `${wants}. This browser doesn't say if you have that much free.` };
}

function card(needs, { gpu }) {
  if (!needs.gpu) return;
  if (!gpu || gpu.state === "unsure") return { level: "borderline", why: "gpu_unknown", reason: "The graphics check didn't finish, so it may not run here." };
  if (gpu.state !== "ok") return { level: "fail", why: "gpu", fix: "browser", reason: "It needs a graphics card this browser can use. Turning on hardware acceleration can help." };
  if (Math.min(gpu.bufferMB, gpu.bindingMB) < (needs.bindingMB ?? 0)) return { level: "fail", why: "gpu_limit", reason: "It works in bigger pieces than this browser lets your graphics card hold." };
  if (needs.f16 && !gpu.f16) return { level: "fail", why: "gpu_f16", reason: "It needs a kind of math (16-bit) that your graphics card or browser doesn't offer." };
  const { probe } = gpu, wanted = Math.min(needs.gpuMB ?? 0, PROBE.capMB);
  if (probe && /full|lost/.test(probe.state) && probe.okMB < wanted) return { level: needs.peakMB ? "fail" : "borderline", why: "gpu_memory",
    fix: "again", reason: "Your graphics card ran out of memory in a quick test. Closing other apps can help." };
}

function room(needs, { roomMB, saved }) {
  const wanted = needs.downloadMB * 1.1;
  if (saved || roomMB === null || roomMB >= wanted) return;
  // Most tools still run when the browser cannot keep the model. They download it again next time.
  return needs.mustStore
    ? { level: "fail", why: "space", fix: "again", reason: `It needs ${size(wanted)} of space and this browser has ${size(roomMB)} left for it. Free up some space, then check again.` }
    : { level: "borderline", why: "space", fix: "again", reason: `This browser has ${size(roomMB)} left for a ${size(needs.downloadMB)} model, so it may download again next time.` };
}

/**
 * Compares one entry of model-needs.js with the facts. Pure: same input, same answer.
 * The worst finding decides. When two are equally bad, the first in the list speaks.
 */
export function judge(needs, facts) {
  const { handheld: phone, slow, saved, battery } = facts;
  // A page that is not isolated gets one thread, however many the processor has.
  const threads = facts.isolated ? facts.threads : facts.threads && 1;
  const findings = [
    needs.runsHere?.() === false && { level: "fail", why: "browser", fix: "browser", reason: needs.elsewhere },
    phone && needs.computer && { level: "fail", why: "computer", fix: "browser", reason: "It needs a computer." },
    card(needs, facts),
    memory(needs, facts),
    room(needs, facts),
    threads && threads < (needs.threads ?? 0) && { level: "borderline", why: "slow", reason: "It will run here, but slowly." },
    slow && !saved && needs.downloadMB >= 100 && { level: "borderline", why: "connection", reason: `You're on a slow connection or Data Saver, and it downloads ${size(needs.downloadMB)}.` },
  ].filter(Boolean);
  const worst = findings.reduce((a, b) => RANK[b.level] > RANK[a.level] ? b : a, { level: "pass", why: "ok", reason: "Your device can run this for free." });
  const result = { verdict: worst.level, why: worst.why, reason: worst.reason, fix: worst.fix ?? null, all: findings.map(f => f.why) };
  if (battery && !battery.charging && battery.level < 0.2) result.note = "Your battery is low. Plug in first.";
  // The first of those that do best here, and only if it does better than this one.
  for (const other of worst.level === "pass" ? [] : needs.smaller ?? []) {
    const { verdict } = judge(other, { ...facts, saved: false });
    if (RANK[verdict] < RANK[result.smaller?.verdict ?? worst.level]) result.smaller = { needs: other, verdict };
  }
  return result;
}

// ---- What this device remembers ----

// Only slow answers are kept: the graphics card, the probe and "Try anyway". Room and
// battery change by the hour, and the verdict is worked out again in no time, so a
// new model or a corrected number counts at once. It stays on this device.
const KEY = "td-device-v1", DAY = 86_400_000;
export const KEEP_MS = 30 * DAY, KEEP_UNSURE_MS = DAY;
const signature = n => [n?.userAgent, n?.hardwareConcurrency, n?.deviceMemory, n?.maxTouchPoints].join("|");

export function recall(scope = globalThis, now = Date.now()) {
  const saved = safe(() => JSON.parse(scope.localStorage.getItem(KEY)));
  const blank = { of: signature(scope.navigator), at: now, tried: [] };
  if (saved?.of !== blank.of || !Array.isArray(saved.tried)) return blank;
  const { gpu } = saved, settled = !gpu || gpu.state === "ok" && !/unsure|full|lost/.test(gpu.probe?.state ?? "");
  const age = now - saved.at;
  if (!(age >= 0 && age < KEEP_MS)) return blank;
  // Memory frees up and settings change, so bad news is asked again after a day.
  return settled || age < KEEP_UNSURE_MS ? saved : { ...saved, gpu: undefined };
}
const keep = (scope, record) => safe(() => scope.localStorage.setItem(KEY, JSON.stringify(record)));

/** The person chose to run this model after a warning. Don't warn them again. */
export function rememberTry(key, scope = globalThis) {
  const record = recall(scope);
  if (!record.tried.includes(key)) keep(scope, { ...record, tried: [...record.tried, key] });
}

/**
 * The whole check for one entry of model-needs.js. `saved`: the model is already on
 * this device. `again`: forget the remembered answer and look once more.
 * Resolves { verdict: "pass" | "borderline" | "fail", why, reason, fix, all, facts,
 * tried, smaller?, note? }.
 */
export async function checkDevice(needs, { scope = globalThis, saved = false, again = false, now = Date.now() } = {}) {
  try {
    const record = recall(scope, now);
    const known = again ? undefined : record.gpu;
    const facts = { ...await detect({ scope, gpu: !!needs.gpu, tool: needs.tool, known }), saved };
    let result = judge(needs, facts);
    // Probe only where it can change the answer and where a full card cannot take the
    // page down: never on a phone, and not on a computer that says it is short of memory.
    const { gpu } = facts, target = Math.min(needs.gpuMB ?? 0, PROBE.capMB);
    if (needs.gpu && target && gpu?.state === "ok" && !facts.handheld && (facts.memoryGB ?? UNKNOWN_GB) >= 8 && result.verdict !== "fail"
      && !(gpu.probe && (gpu.probe.state !== "ok" || gpu.probe.okMB >= target))) {
      facts.gpu = { ...gpu, probe: await probeGpuMemory(scope.navigator.gpu, target) };
      result = judge(needs, facts);
    }
    if (facts.gpu && facts.gpu !== known) keep(scope, { ...record, at: now, gpu: facts.gpu });
    return { ...result, facts, tried: record.tried.includes(needs.key) };
  } catch {
    return { verdict: "pass", why: "unchecked", reason: "", fix: null, all: [], facts: null, tried: false };
  }
}
