// One physical Safari session. No credentials, device names, serials or media in the receipt.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { verifyClip } from "../tests/qa/verify-clip.mjs";
import { pathToFileURL } from "node:url";
import { currentQaRun } from "./loop/qa-run.mjs";
import { ORIGIN as origin, openSession, productionRelease as release } from "./iphone-safari.mjs";

const driver = process.env.QA_SAFARIDRIVER_URL || "http://127.0.0.1:51962";

async function run() {
  assert(process.env.QA_IPHONE_UDID, "Set QA_IPHONE_UDID for the paired physical iPhone");
  const build = await release();
  // One QA run per session: the pages mark it on every report and the receipt keeps it.
  const qaRun = currentQaRun();
  const { capabilities, session, js, until, click, close } = await openSession(driver, process.env.QA_IPHONE_UDID);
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
    await close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().then(r => console.log(JSON.stringify(r))).catch(e => { console.error(e.message); process.exitCode = 1; });
}
