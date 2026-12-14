import { test, expect, download, wav } from "../fixture.mjs";
import { capture } from "../capture-metrics.mjs";
import { validEvent } from "../../../src/worker/observability.js";

test("@voice repeated navigation and click to decoded speech benchmark", async ({ page }, info) => {
  test.skip(process.env.QA_VOICE_LOOP !== "1", "Opt-in repeat benchmark");
  test.setTimeout(600_000);
  const events = await capture(page);
  await page.addInitScript(() => {
    localStorage.setItem("td-metrics-v1","on");
    localStorage.setItem("tooldrawer:voice-model","small");
    new MutationObserver((_, observer) => {
      const play = document.querySelector("#v-playBtn");
      if (!play || play.disabled || !play.getClientRects().length) return;
      window.readyAt = performance.now();
      observer.disconnect();
    }).observe(document,{subtree:true,attributes:true,childList:true});
    document.addEventListener("focusin", e => {
      if (e.target.id === "v-editor" && !window.interactiveAt) window.interactiveAt = performance.now();
    }, true);
  });
  const edit = page.locator("#v-editBtn"), editor = page.locator("#v-editor");
  const pages = [], plays = [];
  for (let i=0; i<100; i++) {
    await page.goto("/voice");
    // First Edit click that actually opens a focused editor; Escape leaves the text untouched.
    for (const end = Date.now() + 60_000; !await page.evaluate(() => window.interactiveAt);) {
      expect(Date.now()).toBeLessThan(end);
      await edit.click({timeout:1000}).catch(() => {});
    }
    await expect(editor).toBeFocused();
    await editor.press("Escape");
    await expect(editor).toBeHidden();
    await page.waitForFunction(() => window.readyAt && performance.getEntriesByName("first-contentful-paint").length);
    pages.push(await page.evaluate(() => {
      const n = performance.getEntriesByType("navigation")[0];
      return {ttfb:n.responseStart, dom:n.domContentLoadedEventEnd, load:n.loadEventEnd,
        fcp:performance.getEntriesByName("first-contentful-paint")[0].startTime, ready:window.readyAt,
        interactive:window.interactiveAt};
    }));
  }
  await info.attach("navigation.json",{body:JSON.stringify(pages),contentType:"application/json"});
  const play = page.locator("#v-playBtn");
  for (let i=0; i<=20; i++) {
    await page.locator("#v-editBtn").click();
    await page.locator("#v-editor").fill("The boat arrived at gate " + (10+i) + ".");
    await page.locator("#v-editor").press("Escape");
    await play.evaluate(el => el.addEventListener("click", () => {
      window.clickAt = performance.now();
      window.oldSrc = window.player.currentSrc;
    }, {once:true,capture:true}));
    await play.click();
    const elapsed = await page.waitForFunction(() => {
      if (!document.querySelector("#v-err").hidden) throw Error("Speech failed");
      if (player.currentSrc !== oldSrc && player.currentSrc.startsWith("blob:") && !player.paused &&
          !player.muted && player.currentTime > 0) return performance.now()-clickAt;
    }, null,{timeout:120000});
    const ms = await elapsed.jsonValue();
    await play.click();
    await expect.poll(() => events.filter(e=>e.event==="run_finished").length).toBe(i+1);
    const result = events.filter(e=>e.event==="run_finished").at(-1);
    expect(result).toMatchObject({action:"ready",backend:"wasm",reused:0,silent:false});
    plays.push({ms, generation:result.ms, compute:result.compute_ms, warm:result.warm});
  }
  expect(wav(await download(page,page.locator("#v-wavBtn"),/\.wav$/))).toBeGreaterThan(.5);
  await info.attach("playback.json.txt",{body:JSON.stringify(plays),contentType:"application/json"});
  expect(events.every(validEvent)).toBe(true);
  for (const r of events.filter(e=>e.event==="run_finished")) {
    expect(events.filter(e=>e.event==="playback" && e.action==="started" && e.run===r.run)).toHaveLength(1);
  }
});
