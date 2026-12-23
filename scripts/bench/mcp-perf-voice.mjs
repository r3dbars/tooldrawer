// Opt-in inference timings (--voice, --transcribe). Real models run in Chrome; weights come from
// dist/qa-models when present (npm run models -- --cache). Runtime scripts still need a connection.
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch } from "./mcp-perf-app.mjs";
import { serveWorker, serveModels, routeModels, routePublic } from "./mcp-perf-serve.mjs";
import { loadWorker } from "./mcp-perf-server.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SCRIPT_A = "The red kite flew home over the quiet harbor. Everyone waved from the pier as the evening bell rang.";
const SCRIPT_B = "A small boat crossed the bay at dawn. The fishermen sang while the gulls circled overhead.";

async function newPage(browser, origin, modelOrigin, context) {
  context ||= await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "block" });
  if (modelOrigin) await routeModels(context, modelOrigin);
  await routePublic(context);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    if (location.protocol === "http:") localStorage.setItem("tooldrawer:voice-model", "small");
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {}, readText: async () => "" } });
    window.__t = { blobPlaying: [] };
    const Base = window.Audio;
    window.Audio = class extends Base {
      constructor(...a) {
        super(...a);
        window.player = this;
        // A short data: clip unlocks audio at Play; only a synthesized blob counts as speech.
        this.addEventListener("playing", () => { if (this.src.startsWith("blob:") && this.duration > 0.1) window.__t.blobPlaying.push(performance.now()); });
      }
    };
  });
  return { page, context, errors };
}

// Sets the script, presses Play and watches the play button/deck until synthesis ends.
async function synthesize(page, script, { navigate = true, timeoutMs = 240000 } = {}) {
  if (navigate) await page.goto(page.__origin + "/voice");
  await page.waitForSelector("#v-playBtn");
  const editor = page.locator("#v-editor");
  if (!(await editor.isVisible())) {
    const edit = page.locator("#v-editBtn");
    if (await edit.isVisible()) await edit.click(); else await page.locator("#v-reader .sent").first().click();
  }
  await editor.fill(script);
  await editor.press("Escape");
  await page.evaluate(() => {
    const t = window.__t;
    Object.assign(t, { firstAudio: null, done: null, sawBusy: false, phases: [] });
    t.blobPlaying.length = 0;
    const btn = document.querySelector("#v-playBtn"), cancel = document.querySelector("#v-cancel"), deck = document.querySelector("#v-deckLeft");
    new MutationObserver(() => {
      const now = performance.now();
      const status = deck.textContent.trim();
      if (status && t.phases.at(-1)?.[1] !== status) t.phases.push([now, status]);
      if (!t.firstAudio && btn.getAttribute("aria-label") === "Pause") t.firstAudio = now;
      if (!cancel.hidden) t.sawBusy = true;
      else if (t.sawBusy && !t.done) t.done = now;
    }).observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
  });
  const t0 = await page.evaluate(() => (window.__t.t0 = performance.now()));
  await page.locator("#v-playBtn").click();
  await page.waitForFunction(() => window.__t.done || (document.querySelector("#v-err") && !document.querySelector("#v-err").hidden), null, { timeout: timeoutMs, polling: 25 });
  await page.waitForFunction(() => window.__t.blobPlaying.length || (document.querySelector("#v-err") && !document.querySelector("#v-err").hidden), null, { timeout: 10000, polling: 25 }).catch(() => {});
  return page.evaluate(t0 => {
    const t = window.__t;
    const firstPlay = Math.min(t.firstAudio ?? Infinity, t.blobPlaying[0] ?? Infinity);
    const phase = re => { const p = t.phases.find(([, s]) => re.test(s)); return p ? p[0] - t0 : null; };
    const err = document.querySelector("#v-err");
    return {
      firstAudioMs: Number.isFinite(firstPlay) ? firstPlay - t0 : null,
      synthesisDoneMs: t.done == null ? null : t.done - t0,
      voiceReadyMs: phase(/Preparing audio · 1 of/), // end of model download + init, start of synthesis
      audioSec: window.player?.duration ?? null,
      error: err && !err.hidden ? err.innerText : null,
    };
  }, t0);
}

export async function measureVoice({ log = () => {} } = {}) {
  const models = existsSync(ROOT + "dist/qa-models") && readdirSync(ROOT + "dist/qa-models").length > 0;
  const server = await serveWorker(await loadWorker());
  const modelServer = models ? await serveModels() : null;
  const browser = await launch();
  try {
    const { page, context, errors } = await newPage(browser, server.origin, modelServer?.origin);
    page.__origin = server.origin;
    const out = { modelsFromLocalCache: models, scriptChars: [SCRIPT_A.length, SCRIPT_B.length] };
    out.cold = await synthesize(page, SCRIPT_A); log("voice cold", out.cold);
    out.warm = await synthesize(page, SCRIPT_B, { navigate: false }); log("voice warm (same page, model resident)", out.warm);
    // New page, same browser profile: weights/runtime come from HTTP and Cache Storage, not memory.
    const second = await newPage(browser, server.origin, modelServer?.origin, context);
    second.page.__origin = server.origin;
    out.reload = await synthesize(second.page, SCRIPT_A); log("voice reload (cached weights)", out.reload);
    out.pageErrors = [...errors, ...second.errors].slice(0, 5);
    return out;
  } finally {
    await browser.close();
    server.close(); modelServer?.close();
  }
}

// Transcribe: use the public 11-second sample the Transcribe panel offers, if the panel exposes it.
export async function measureTranscribe({ log = () => {} } = {}) {
  const models = existsSync(ROOT + "dist/qa-models") && readdirSync(ROOT + "dist/qa-models").length > 0;
  const server = await serveWorker(await loadWorker());
  const modelServer = models ? await serveModels() : null;
  const browser = await launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "block" });
    if (modelServer) await routeModels(context, modelServer.origin);
    await routePublic(context);
    const out = { modelsFromLocalCache: models };
    let page;
    const run = async name => {
      page = await context.newPage();
      await page.goto(server.origin + "/transcribe");
      const sample = page.locator("#tx-sampleBtn");
      await sample.waitFor({ state: "visible", timeout: 15000 });
      await page.evaluate(() => {
        const t = window.__tx = { first: null, done: null };
        const draft = document.querySelector("#tx-draft"), result = document.querySelector("#tx-result");
        new MutationObserver(() => {
          const now = performance.now();
          if (!t.first && ((!draft.hidden && draft.textContent.trim()) || !result.hidden)) t.first = now;
          if (!t.done && !result.hidden && document.querySelector("#tx-output").textContent.trim().length > 20) t.done = now;
        }).observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
      });
      const start = await page.evaluate(() => performance.now());
      await sample.click();
      await page.waitForFunction(() => window.__tx.done || (document.querySelector("#tx-err") && !document.querySelector("#tx-err").hidden), null, { timeout: 300000, polling: 50 });
      out[name] = await page.evaluate(start => ({
        firstTextMs: window.__tx.first == null ? null : window.__tx.first - start,
        totalMs: window.__tx.done == null ? null : window.__tx.done - start,
        error: document.querySelector("#tx-err")?.hidden === false ? document.querySelector("#tx-err").innerText : null,
      }), start);
      log("transcribe " + name, out[name]);
    };
    await run("cold");
    await page.close();
    // The panel has no re-run button after a result, so "warm" is a fresh page in the same
    // browser profile: weights and runtime come from the HTTP/Cache Storage layers.
    await run("warm");
    return out;
  } finally {
    await browser.close();
    server.close(); modelServer?.close();
  }
}
