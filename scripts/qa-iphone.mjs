// One physical Safari session. No credentials, device names, serials or media in the receipt.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { verifyClip } from "../tests/qa/verify-clip.mjs";
import { pathToFileURL } from "node:url";
import { currentQaRun } from "./loop/qa-run.mjs";

const origin = "https://tooldrawer.app";
const driver = "http://127.0.0.1:51962";
async function command(path, data, method = "POST") {
  const res = await fetch(driver + path, { method, headers: { "content-type": "application/json" },
    body: JSON.stringify(data), signal: AbortSignal.timeout(45000) });
  const { value } = await res.json();
  if (!res.ok) throw Error(value.error + " at " + path.split("/").at(-1));
  return value;
}

async function release() {
  const res = await fetch(origin + "/health", { redirect: "error", signal: AbortSignal.timeout(10000) });
  const { release } = await res.json();
  assert.match(release, /^[0-9a-f]{40}$/);
  return release;
}

async function run() {
  assert(process.env.QA_IPHONE_UDID, "Set QA_IPHONE_UDID for the paired physical iPhone");
  const build = await release();
  // One QA run per session: the pages mark it on every report and the receipt keeps it.
  const qaRun = currentQaRun();
  const {sessionId, capabilities} = await command("/session", { capabilities: { alwaysMatch: {
    browserName: "safari", platformName: "iOS", "safari:useSimulator": false,
    "safari:deviceUDID": process.env.QA_IPHONE_UDID,
  } } });
  assert(sessionId);
  const session = (path, data, method) => command("/session/" + sessionId + path, data, method);
  const js = script => session("/execute/sync", { script, args: [] });
  async function until(expression) {
    const end = Date.now() + 20000;
    do {
      if (await js("return !!(" + expression + ")")) return;
      await delay(200);
    } while (Date.now() < end);
    throw Error("Timed out waiting for " + expression);
  }
  async function click(selector) {
    await until('document.querySelector("' + selector + '")?.getClientRects().length');
    await js('document.querySelector("' + selector + '").scrollIntoView({block:"center",behavior:"instant"})');
    await delay(350);
    // iOS tap coordinates can shift with Safari's bars. Use WebDriver Enter
    // on the visible, focused control to trigger a trusted activation.
    assert(await js(`const el = document.querySelector("${selector}");
      const r = el.getBoundingClientRect();
      el.focus({preventScroll:true});
      return document.activeElement === el &&
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))`));
    await session("/actions", { actions: [{ type: "key", id: "keyboard", actions: [
      { type: "keyDown", value: "\uE007" }, { type: "keyUp", value: "\uE007" },
    ] }] });
  }
  async function audio() {
    const encoded = await session("/execute/async", { args: [], script: `
      const done = arguments[arguments.length - 1];
      const reader = new FileReader();
      reader.onload = () => done(reader.result.split(",")[1]);
      fetch(document.querySelector("#audio-sample audio").src).then(r => r.blob()).then(b => reader.readAsDataURL(b));
    ` });
    return Buffer.from(encoded, "base64");
  }
  try {
    assert.equal(capabilities.platformName.toLowerCase(), "ios");
    assert.notEqual(capabilities["safari:useSimulator"], true);
    await session("/url", { url: origin + "/privacy?td_probe=audit&td_qa_run=" + qaRun });
    assert(await js(`return location.origin === "${origin}" && /iPhone/.test(navigator.userAgent)
      && navigator.maxTouchPoints > 0 && sessionStorage.getItem("td-probe") === "audit"
      && sessionStorage.getItem("td-qa-run") === "${qaRun}"
      && !navigator.globalPrivacyControl && navigator.doNotTrack !== "1" && window.doNotTrack !== "1"
      && !localStorage.getItem("td-metrics-v1") && !localStorage.getItem("td-basic-v1")`),
      "Requires fresh iPhone automation storage and no privacy opt-out");
    await js('document.querySelector("#usage-choice").click()');
    await until('localStorage.getItem("td-metrics-v1") === "on"');
    await session("/url", { url: origin + "/?classic=1&tour=1&td_probe=audit&td_qa_run=" + qaRun });
    await js(`
      window.receipts = [];
      const send = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        if (url !== "/api/events") return send(url, options);
        const events = JSON.parse(options.body);
        if (!events.every(e => e.probe === "audit" && e.qa_run === "${qaRun}")) throw Error("Missing audit marker");
        const res = await send(url, {...options, headers: {...options.headers, "X-ToolDrawer-Probe":"audit",
          "X-ToolDrawer-QA-Run":"${qaRun}"}});
        if (res.status === 202 && res.headers.get("X-ToolDrawer-Probe") === "audit" &&
            res.headers.get("X-ToolDrawer-QA-Run") === "${qaRun}" &&
            Number(res.headers.get("X-Accepted-Events")) === events.length)
          for (const e of events) if (e.surface === "web" && e.event === "control")
            receipts.push({id:e.id, action:e.action});
        return res;
      };
    `);
    await until('typeof document.querySelector(".bridge")?.onclick === "function"');
    await js('document.querySelector(".bridge").click()');
    await until('document.querySelector(".bridge").classList.contains("on")');
    await js('document.querySelector(".cut-phrase").scrollIntoView({block:"center",behavior:"instant"})');
    await until('document.querySelector("#audio-sample audio").src.startsWith("blob:")');
    const original = await audio();
    await click(".cut-phrase");
    await until('document.querySelector(".sample-save").href.startsWith("blob:")');
    await click(".play-clip");
    await delay(700);
    await until('document.querySelector("#audio-sample audio").currentTime > 0.05');
    // Inspect the exact download target without writing to Files or dismissing system prompts.
    assert(await js(`const save = document.querySelector(".sample-save");
      save.addEventListener("click", e => e.preventDefault(), { once:true });
      return save.href === document.querySelector("#audio-sample audio").src && save.download.endsWith(".wav")`));
    await click(".sample-save");
    const clip = verifyClip(original, await audio());
    await click(".undo-cut");
    await until('!document.querySelector(".sample-save").hasAttribute("href")');
    const actions = ["home.clip_cut", "home.clip_play", "home.clip_save", "home.clip_undo"];
    await until(JSON.stringify(actions) + ".every(a => receipts.some(e => e.action === a))");
    const events = (await js("return receipts")).filter(e => actions.includes(e.action));
    assert.deepEqual(events.map(e => e.action), actions);
    assert.equal(new Set(events.map(e => e.id)).size, actions.length);
    assert.equal(await release(), build);
    return { build, qa_run: qaRun, surface: "physical-iphone-safari", version: capabilities.browserVersion, clip, events };
  } finally {
    await session("", undefined, "DELETE");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().then(r => console.log(JSON.stringify(r))).catch(e => { console.error(e.message); process.exitCode = 1; });
}
