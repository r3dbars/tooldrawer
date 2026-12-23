// Do the website tools stay fast and give their memory back after an hour of use? Runs many
// jobs in one tab of real desktop Chrome, switches tools (some in the middle of a job), and
// records after each job: time, heap after a forced collection, process memory for the page and
// the GPU, and what is still alive (workers, object URLs, canvases, image bitmaps, WASM memory).
// `--help` lists the options.
//
// Needs macOS: it reads each process's physical footprint, the number Activity Monitor shows,
// which counts GPU memory.
import { chromium } from "@playwright/test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOLS, median } from "./web-latency.mjs";

const PLAN = "tour,cutout:30,over,leave,upscale:9,over,leave,clean-audio:20,over,leave,transcribe:20,leave,voice:30,leave,switch:40,idle:75";
const USAGE = `Usage:
  npm run dev -- --port 9018            (another terminal)
  node scripts/bench/soak.mjs --base http://127.0.0.1:9018 --inputs dist/soak/in --label new
  node scripts/bench/soak.mjs --plan cutout:6,leave,switch:10 --off webgpu --memory 8

  --inputs <folder>   synthetic files, used in name order and then again from the start: photo*.jpg
                      (cutout), up*.png (upscale), noisy*.mp3 (clean-audio), talk*.mp3 (transcribe)
  --plan <steps>      run in order: tour (open all five tools, use none), <tool>:<jobs>, over (Start
                      over), leave (open another tool), idle:<seconds>, switch:<count> and vm (what
                      each process holds its memory for)
  --memory <GB>       set navigator.deviceMemory
  --off webgpu        hide the GPU
  --hidden 1          hide the page at each idle step
  --hash 1            also hash each picture
  --profile <folder>  keep a Chrome profile between runs, so models are not downloaded again
  --label <name>      write the results to dist/soak/<name>.json

Without --plan: ${PLAN}`;
if (process.argv.includes("--help")) { console.log(USAGE); process.exit(); }
const opts = { base: "http://127.0.0.1:9018", inputs: "dist/soak/in", label: "run", plan: PLAN, off: "", port: "9333" };
for (let i = 2; i < process.argv.length; i += 2) opts[process.argv[i].slice(2)] = process.argv[i + 1];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const files = prefix => readdirSync(opts.inputs).filter(f => f.startsWith(prefix)).sort().map(f => join(opts.inputs, f));
const INPUTS = { cutout: files("photo"), upscale: files("up"), "clean-audio": files("noisy"), transcribe: files("talk") };

// ---- What is alive. Runs first in the page and in every worker. ----
function count() {
  const s = self.__soak = { memories: [], canvases: [], bitmaps: [], urls: new Map() };
  const wrap = (object, name, after) => {
    const original = object?.[name];
    if (!original) return;
    object[name] = function (...args) {
      const result = original.apply(this, args);
      try { after(result, args, this); } catch {}
      return result;
    };
  };
  const Memory = WebAssembly.Memory;
  WebAssembly.Memory = new Proxy(Memory, { construct(target, args) {
    const memory = Reflect.construct(target, args);
    s.memories.push(new WeakRef(memory));
    return memory;
  } });
  wrap(URL, "createObjectURL", (url, [blob]) => s.urls.set(url, blob.size || 0));
  wrap(URL, "revokeObjectURL", (_, [url]) => s.urls.delete(url));
  const later = object => Promise.resolve(object).then(o => s.bitmaps.push(new WeakRef(o)), () => {});
  wrap(self, "createImageBitmap", later);
  if (self.OffscreenCanvas) {
    wrap(OffscreenCanvas.prototype, "transferToImageBitmap", later);
    wrap(OffscreenCanvas.prototype, "getContext", (_, __, c) => { if (!c.__seen) s.canvases.push(new WeakRef(c)); c.__seen = true; });
  }
  if (self.HTMLCanvasElement)
    wrap(HTMLCanvasElement.prototype, "getContext", (_, __, c) => { if (!c.__seen) s.canvases.push(new WeakRef(c)); c.__seen = true; });
  s.read = () => {
    const live = list => list.map(r => r.deref()).filter(Boolean), sum = list => list.reduce((a, b) => a + b, 0);
    const pixels = list => ({ n: list.filter(c => c.width).length, mb: Math.round(sum(list.map(c => c.width * c.height * 4)) / 1e6) });
    return {
      urls: { n: s.urls.size, mb: Math.round(sum([...s.urls.values()]) / 1e6) }, canvases: pixels(live(s.canvases)), bitmaps: pixels(live(s.bitmaps)),
      wasm_mb: Math.round(sum(live(s.memories).map(m => m.buffer.byteLength)) / 1e6),
    };
  };
}
function machine({ memory, off }) {
  // A busy network can report 3g for a moment, which sends every model to the CPU and stops loading on open.
  if (self.NetworkInformation) Object.defineProperty(NetworkInformation.prototype, "effectiveType", { configurable: true, get: () => "4g" });
  if (memory) Object.defineProperty(Navigator.prototype, "deviceMemory", { configurable: true, get: () => memory });
  if (off) Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined });
}

// ---- Process memory. Prints the highest footprint of each process since the last question. ----
const SAMPLER = `
import ctypes, sys, json, threading, time
lib = ctypes.CDLL('/usr/lib/libproc.dylib')
pids, peak, top, lock = [], {}, [0], threading.Lock()
def read(pid):
    b = (ctypes.c_uint64 * 64)()
    return b[9] if lib.proc_pid_rusage(pid, 4, ctypes.byref(b)) == 0 else 0
def loop():
    while True:
        with lock:
            now = {p: read(p) for p in pids}
            for p in now: peak[p] = max(peak.get(p, 0), now[p])
            top[0] = max(top[0], sum(now.values()))
        time.sleep(0.03)
threading.Thread(target=loop, daemon=True).start()
for line in sys.stdin:
    with lock:
        pids[:] = json.loads(line)
        print(json.dumps({'now': {p: read(p) for p in pids}, 'peak': {p: peak.get(p, 0) for p in pids}, 'top': top[0]}), flush=True)
        peak.clear(); top[0] = 0
`;
function sampler() {
  const child = spawn("python3", ["-I", "-c", SAMPLER], { stdio: ["pipe", "pipe", "inherit"] });
  let waiting = [], text = "";
  child.stdout.on("data", chunk => {
    const lines = (text += chunk).split("\n");
    text = lines.pop();
    for (const line of lines) waiting.shift()?.(JSON.parse(line));
  });
  return { ask: pids => new Promise(r => { waiting.push(r); child.stdin.write(JSON.stringify(pids) + "\n"); }), stop: () => child.kill() };
}

// ---- Chrome DevTools Protocol, straight to the browser: Playwright hides workers inside workers. ----
async function devtools(port) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const socket = new WebSocket(webSocketDebuggerUrl), waiting = new Map(), workers = new Map();
  await new Promise((r, no) => { socket.onopen = r; socket.onerror = no; });
  let id = 0;
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject, method });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const follow = async session => {
    await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, session).catch(() => {});
  };
  socket.onmessage = async ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const { resolve, reject, method } = waiting.get(m.id);
      waiting.delete(m.id);
      return m.error ? reject(Error(method + ": " + m.error.message)) : resolve(m.result);
    }
    if (m.method === "Target.attachedToTarget") {
      const { sessionId, targetInfo } = m.params;
      if (targetInfo.type === "worker") {
        workers.set(sessionId, { nested: !!m.sessionId && workers.has(m.sessionId) });
        send("Runtime.evaluate", { expression: `(${count})()` }, sessionId).catch(() => {});
      }
      await follow(sessionId);
      send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
    }
    if (m.method === "Target.detachedFromTarget") workers.delete(m.params.sessionId);
  };
  return { send, follow, workers, close: () => socket.close() };
}

// ---- One job of each tool, timed in the page from the input to the result. ----
const WORDS = "The ferry leaves at nine|Please water the tomatoes tonight|Our train was late again|Turn left after the bakery|The recipe needs two lemons|She folded the map|Bring a warm coat|The hose is behind the shed|We counted the painted boats|Keep going until the river".split("|");
const jobs = {
  async voice(page, n) {
    await page.locator("#v-editBtn").click();
    // Each edit changes part of the script, as a person would.
    await page.locator("#v-editor").fill([0, 1, 2].map(k => WORDS[(n * (k + 1) + k) % WORDS.length] + ", take " + (n + k) + ".").join(" "));
    await page.locator("#v-editBtn").click();
    await page.evaluate(() => { self.__heard = 0; });
    const from = await page.evaluate(() => performance.now());
    await page.locator("#v-playBtn").click();
    const at = await (await page.waitForFunction(() => self.__heard || false, null, { polling: "raf", timeout: 300_000 })).jsonValue();
    await page.locator("#v-cancel").waitFor({ state: "hidden", timeout: 300_000 });
    await page.locator("#v-playBtn").click();
    return at - from;
  },
  async transcribe(page, n) {
    await page.evaluate(() => { document.querySelector("#tx-output").textContent = ""; });
    await start(page, "transcribe", n);
    return finish(page, () => !document.querySelector("#tx-result").hidden && document.querySelector("#tx-output").textContent.trim().length > 40
      && performance.now() - self.__from);
  },
};
for (const id of ["cutout", "clean-audio", "upscale"]) jobs[id] = async (page, n) => {
  await over(page, id);
  await start(page, id, n);
  return finish(page, id => {
    const root = document.querySelector(`main[data-panel="${id}"]`);
    if (root.querySelector("progress").hidden && !root.querySelector(".output").childElementCount && root.querySelector(".note").textContent)
      throw Error(root.querySelector(".note").textContent);
    return root.querySelector("progress").hidden && root.querySelector(".output").childElementCount > 0 && performance.now() - self.__from;
  }, id);
};
const finish = async (page, test, arg) => (await page.waitForFunction(test, arg, { polling: "raf", timeout: 300_000 })).jsonValue();
const start = (page, id, n) => page.locator(id === "transcribe" ? "#tx-file" : `main[data-panel="${id}"] input[type="file"]`).setInputFiles(INPUTS[id][n % INPUTS[id].length]);
async function over(page, id) {
  const again = page.locator(`main[data-panel="${id}"]`).getByRole("button", { name: "Start over" });
  if (await again.isVisible()) await again.click();
}
// Two versions made the same picture when these match.
const pixels = (page, id) => page.evaluate(async id => {
  const picture = [...document.querySelectorAll(`main[data-panel="${id}"] .output canvas`)].at(-1);
  if (!picture?.width) return;
  const g = new OffscreenCanvas(picture.width, picture.height).getContext("2d", { willReadFrequently: true });
  g.drawImage(picture, 0, 0);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", g.getImageData(0, 0, picture.width, picture.height).data));
  return Array.from(hash.slice(0, 6), b => b.toString(16).padStart(2, "0")).join("");
}, id);
const READY = { voice: "#v-playBtn", transcribe: "#tx-pickBtn" };
async function open(page, id) {
  await page.locator("#toolSwitch").click();
  await page.locator(`.dr-item[data-tool="${id}"]`).first().click();
  await page.locator(READY[id] ?? `main[data-panel="${id}"]:visible`).first().waitFor();
}

const profile = opts.profile || mkdtempSync(join(tmpdir(), "td-soak-")), rows = [], errors = [];
const context = await chromium.launchPersistentContext(profile, {
  channel: "chrome", viewport: { width: 1280, height: 900 },
  args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required", "--remote-debugging-port=" + opts.port, "--remote-allow-origins=*"],
});
const memory = sampler();
let cdp;
try {
  const page = context.pages()[0] ?? await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(count);
  await page.addInitScript(machine, { memory: Number(opts.memory) || 0, off: opts.off.includes("webgpu") });
  await page.addInitScript(() => {
    addEventListener("change", e => { if (e.target.type === "file") self.__from = performance.now(); }, true);
    const heard = () => { self.__heard ||= performance.now(); }, begin = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer?.sampleRate === 24000 && this.buffer.length > 2400) heard();
      return begin.apply(this, args);
    };
    addEventListener("playing", e => { if (e.target.duration > 0.2) heard(); }, true);
    const Native = window.Audio;
    window.Audio = class extends Native { constructor(...a) { super(...a); this.addEventListener("playing", () => { if (this.duration > 0.2) heard(); }); } };
  });
  cdp = await devtools(opts.port);
  const { targetInfos } = await cdp.send("Target.getTargets");
  const { sessionId: main } = await cdp.send("Target.attachToTarget", { targetId: targetInfos.find(t => t.type === "page").targetId, flatten: true });
  await cdp.follow(main);

  const pids = async () => {
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    return { gpu: processInfo.filter(p => /gpu/i.test(p.type)).map(p => p.id), renderer: processInfo.filter(p => p.type === "renderer").map(p => p.id) };
  };
  const mb = (map, list) => Math.round(list.reduce((n, p) => n + (map[p] || 0), 0) / 1e6);
  async function measure(step, extra = {}, settle = 700) {
    const p = await pids(), before = await memory.ask([...p.renderer, ...p.gpu]);
    // WASM threads sleep between jobs and answer nothing.
    const sessions = [main, ...[...cdp.workers].filter(([, w]) => !w.nested).map(([s]) => s)], heaps = [];
    const ask = (...args) => Promise.race([cdp.send(...args).catch(() => null), sleep(5000)]);
    for (let round = 0; round < 2; round++) for (const s of sessions) await ask("HeapProfiler.collectGarbage", {}, s);
    await sleep(settle);
    for (const s of sessions) {
      const heap = await ask("Runtime.getHeapUsage", {}, s);
      const seen = await ask("Runtime.evaluate", { expression: "self.__soak?.read()", returnByValue: true }, s);
      heaps.push({ where: s === main ? "page" : "worker",
        heap_mb: +((heap?.usedSize ?? 0) / 1e6).toFixed(1), buffers_mb: Math.round((heap?.backingStorageSize ?? 0) / 1e6), ...seen?.result?.value });
    }
    const after = await memory.ask([...p.renderer, ...p.gpu]);
    const row = { step, ...extra, page_mb: mb(after.now, p.renderer), gpu_mb: mb(after.now, p.gpu), peak_mb: Math.round(before.top / 1e6),
      page_peak_mb: mb(before.peak, p.renderer), gpu_peak_mb: mb(before.peak, p.gpu), page_before_gc_mb: mb(before.now, p.renderer), gpu_before_gc_mb: mb(before.now, p.gpu),
      workers: heaps.filter(h => h.where === "worker").length, threads: [...cdp.workers.values()].filter(w => w.nested).length, heaps };
    rows.push(row);
    const [self_, ...rest] = row.heaps;
    console.log(new Date().toTimeString().slice(3, 8), step.padEnd(16), String(extra.ms ?? "").padStart(6), extra.hash ?? "", "page", row.page_mb, "gpu", row.gpu_mb, "peak", row.peak_mb, `(${row.page_peak_mb}+${row.gpu_peak_mb})`,
      "heap", self_.heap_mb, "buf", self_.buffers_mb, "urls", self_.urls?.n + "/" + self_.urls?.mb, "canvas", self_.canvases?.n + "/" + self_.canvases?.mb, "bmp", self_.bitmaps?.n + "/" + self_.bitmaps?.mb,
      "| workers", row.workers + "+" + row.threads, rest.map(h => `[heap ${h.heap_mb} buf ${h.buffers_mb} wasm ${h.wasm_mb} canvas ${h.canvases?.mb} bmp ${h.bitmaps?.mb} urls ${h.urls?.n}/${h.urls?.mb}]`).join(" "));
  }

  const steps = opts.plan.split(",").map(s => s.split(":")), first = opts.plan.startsWith("tour") ? TOOLS[0] : steps.find(([s]) => TOOLS.includes(s))?.[0] ?? "voice";
  await page.goto(`${opts.base}/${first}?td_probe=audit`);
  await page.locator(READY[first] ?? `main[data-panel="${first}"] .example`).waitFor();
  let current = first;
  await sleep(3000);
  await measure("start", {}, 3000);
  for (const [step, value] of steps) {
    if (TOOLS.includes(step)) {
      if (current !== step) { await open(page, step); current = step; await sleep(2000); await measure("open " + step); }
      for (let n = 0; n < Number(value ?? 1); n++) {
        const ms = await jobs[step](page, n);
        await sleep(300);
        await measure(step, { n, ms: Math.round(ms), ...(opts.hash && { hash: await pixels(page, step) }) });
      }
    } else if (step === "tour") {
      // Opening a tool can load its model, without a word when it is saved here. Give it time, then open the next one.
      for (const id of TOOLS) {
        if (current !== id) await open(page, current = id);
        const ready = await page.locator(".model-note .ready").waitFor({ timeout: 90_000 }).then(() => true, () => false);
        await sleep(6000);
        await measure("tour " + id, { ready });
      }
    } else if (step === "over") {
      await over(page, current);
      await measure("over " + current, {}, 6000);
    } else if (step === "leave") {
      const left = current;
      await open(page, current = TOOLS[(TOOLS.indexOf(current) + 2) % TOOLS.length]);
      await measure("left " + left, { to: current }, 6000);
    } else if (step === "vm") {
      // What each process holds its memory for, by kind.
      const p = await pids();
      for (const pid of [...p.renderer, ...p.gpu]) console.log(spawnSync("footprint", ["-p", String(pid)], { encoding: "utf8" }).stdout.split("\n").slice(1, 14).join("\n"));
    } else if (step === "idle") {
      const hide = hidden => page.evaluate(hidden => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
      if (opts.hidden) await hide(true);
      await sleep(Number(value) * 1000);
      await measure("idle " + value, { tool: current });
      if (opts.hidden) await hide(false);
    } else if (step === "switch") {
      // A fixed order, so two versions do the same work.
      let seed = 7;
      const pick = n => (seed = (seed * 48271) % 2147483647) % n;
      for (let n = 0; n < Number(value); n++) {
        const busy = n % 3 === 1;
        if (busy) {
          await over(page, current);
          if (current === "voice") {
            await page.locator("#v-editBtn").click();
            await page.locator("#v-editor").fill("Switch number " + n + ". " + WORDS[n % WORDS.length] + ".");
            await page.locator("#v-editBtn").click();
            await page.locator("#v-playBtn").click();
          } else await start(page, current, pick(20));
          await sleep(100 + pick(900));
        }
        const from = Date.now();
        await open(page, current = TOOLS.filter(t => t !== current)[pick(4)]);
        const ms = Date.now() - from;
        await sleep(300 + pick(500));
        if (n % 4 === 3) await measure("switch", { n, ms, busy });
      }
    }
  }
} finally {
  mkdirSync("dist/soak", { recursive: true });
  writeFileSync(`dist/soak/${opts.label}.json`, JSON.stringify({ opts, errors, rows }, null, 1));
  cdp?.close();
  memory.stop();
  await context.close();
  if (!opts.profile) rmSync(profile, { recursive: true, force: true });
}
const table = {};
for (const id of TOOLS) {
  const list = rows.filter(r => r.step === id);
  if (list.length < 2) continue;
  const third = Math.max(1, Math.floor(list.length / 3)), at = (part, key) => median(part.map(r => r[key]));
  // Skip the first job, which may load the model. Compare the early jobs with the last ones.
  const early = list.slice(1, 1 + third), late = list.slice(-third);
  table[id] = { jobs: list.length, first_ms: list[0].ms, early_ms: at(early, "ms"), late_ms: at(late, "ms"), early_page: at(early, "page_mb"), late_page: at(late, "page_mb"),
    early_gpu: at(early, "gpu_mb"), late_gpu: at(late, "gpu_mb"), peak: Math.max(...list.map(r => r.peak_mb)) };
}
console.table(table);
if (errors.length) console.log("page errors", errors);
