// One WebDriver session on a physical iPhone's Safari through safaridriver. Shared by
// scripts/qa-iphone.mjs and scripts/qa-iphone-six.mjs. Nothing here prints or returns the
// device name or identifier: callers pass QA_IPHONE_UDID through and keep it out of receipts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export const ORIGIN = "https://tooldrawer.app";

// The production release, from /health. Compare before and after a run: a deploy in
// between makes the run's results belong to two builds.
export async function productionRelease(origin = ORIGIN) {
  const res = await fetch(origin + "/health", { redirect: "error", signal: AbortSignal.timeout(10000) });
  const { release } = await res.json();
  assert.match(release, /^[0-9a-f]{40}$/);
  return release;
}

export function driverClient(driver) {
  return async function command(path, data, method = "POST", timeoutMs = 45000) {
    const res = await fetch(driver + path, { method, headers: { "content-type": "application/json" },
      body: method === "DELETE" ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(timeoutMs) });
    const { value } = await res.json();
    if (!res.ok) throw Error((value?.error || "driver error " + res.status) + " at " + path.split("/").at(-1) +
      (value?.message ? ": " + String(value.message).replace(/\s+/g, " ").slice(0, 300) : ""));
    return value;
  };
}

// Start a dedicated safaridriver on `port` and stop only that process afterwards.
export async function startDriver(port) {
  const child = spawn("safaridriver", ["-p", String(port)], { stdio: "ignore" });
  let exited = null;
  child.on("exit", code => { exited = code ?? "signal"; });
  child.on("error", err => { exited = err.code || "error"; });
  const url = "http://127.0.0.1:" + port;
  const end = Date.now() + 15000;
  for (;;) {
    if (exited !== null) throw Error("safaridriver exited (" + exited + "). Is port " + port + " already in use?");
    try {
      const res = await fetch(url + "/status", { signal: AbortSignal.timeout(2000) });
      if ((await res.json()).value?.ready) break;
    } catch {}
    if (Date.now() > end) { child.kill(); throw Error("safaridriver did not become ready on port " + port); }
    await delay(250);
  }
  return { url, stop: () => { if (exited === null) child.kill(); } };
}

// A session on the paired physical iPhone. `js`, `until` and `click` work on the current page.
export async function openSession(driver, udid) {
  assert(udid, "Set QA_IPHONE_UDID for the paired physical iPhone");
  const command = driverClient(driver);
  const ask = () => command("/session", { capabilities: { alwaysMatch: {
    browserName: "safari", platformName: "iOS", "safari:useSimulator": false, "safari:deviceUDID": udid,
  } } }, "POST", 120000);
  // Right after a session ends the phone can briefly refuse a new one. Retry a few times;
  // a locked phone or disabled Remote Automation keeps failing and the last error is thrown.
  let created;
  for (let attempt = 1; ; attempt++) {
    try { created = await ask(); break; } catch (e) {
      if (attempt >= 4 || !/session not created/.test(e.message)) throw e;
      await delay(5000 * attempt);
    }
  }
  const { sessionId, capabilities } = created;
  assert(sessionId);
  const session = (path, data, method, timeoutMs) => command("/session/" + sessionId + path, data, method, timeoutMs);
  const js = (script, args = []) => session("/execute/sync", { script, args });
  // `script` ends by calling done(value).
  const jsAsync = (script, args = [], timeoutMs = 60000) =>
    session("/execute/async", { script: "const done = arguments[arguments.length - 1];\n" + script, args }, "POST", timeoutMs);
  async function until(expression, timeoutMs = 20000, interval = 200) {
    const end = Date.now() + timeoutMs;
    do {
      if (await js("return !!(" + expression + ")")) return;
      await delay(interval);
    } while (Date.now() < end);
    throw Error("Timed out after " + Math.round(timeoutMs / 1000) + " s waiting for " + expression.slice(0, 160));
  }
  async function click(selector, timeoutMs = 20000) {
    await until('document.querySelector(' + JSON.stringify(selector) + ')?.getClientRects().length', timeoutMs);
    await js('document.querySelector(' + JSON.stringify(selector) + ').scrollIntoView({block:"center",behavior:"instant"})');
    await delay(350);
    // iOS tap coordinates can shift with Safari's bars. Use WebDriver Enter
    // on the visible, focused control to trigger a trusted activation.
    assert(await js(`const el = document.querySelector(${JSON.stringify(selector)});
      const r = el.getBoundingClientRect();
      el.focus({preventScroll:true});
      return document.activeElement === el &&
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))`),
      "Could not focus a visible " + selector);
    await session("/actions", { actions: [{ type: "key", id: "keyboard", actions: [
      { type: "keyDown", value: "\uE007" }, { type: "keyUp", value: "\uE007" },
    ] }] });
  }
  const navigate = url => session("/url", { url }, "POST", 120000);
  const close = () => session("", undefined, "DELETE").catch(() => {});
  return { sessionId, capabilities, session, js, jsAsync, until, click, navigate, close };
}
