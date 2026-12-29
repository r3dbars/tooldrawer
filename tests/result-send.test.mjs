import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { fake, openHarness, settle } from "./fixtures/telemetry/identify-speakers-harness.mjs";
import { buildChatContextPayload } from "../src/tools/identify-speakers/player.js";
import { checkReports } from "./reports.mjs";

// Keep both panels' real ranking, formatting, clipboard and host handlers.
registerHooks({
  resolve(spec, context, next) {
    if (!context.parentURL?.endsWith("/find-moments.js")) return next(spec, context);
    const source = {
      "./find-moments/media.js": `
        export const resolveOrigin = () => "";
        export const createWorkerClient = () => ({ call: async () => ({}), terminate() {} });
        export const loadVideoMetadata = async () => ({ duration: 20 });
        export const captureFramePng = null, fileSpan = null, findCut = null, pictureSince = null, isAbortError = null, pictureAt = null, rasterReferenceImage = null, showAt = null, trimMomentClip = null, watchJumps = player => ({ get time() { return player.currentTime; }, async done() {} });
      `,
      "./find-moments/scan.js": `
        export const scanFrames = async () => [1, 6, 12, 17].map((t, i) => ({
          t, embedding: Float32Array.from([i % 2, 1 - i % 2]), audioRms: 0.5, thumb: "",
        }));
      `,
    }[spec];
    if (!source) return next(spec, context);
    return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
  },
});

async function openResult(t, tool, onSendToHost) {
  const cleanups = [];
  t.after(() => cleanups.forEach(fn => fn()));
  const h = await openHarness(t, { standalone: false, connected: true, onSendToHost });
  if (tool === "identify-speakers") {
    fake.buildChatContextPayload = buildChatContextPayload;
    await h.load();
  } else {
    const { runFindMoments } = await import("../src/tools/find-moments.js");
    await runFindMoments({
      tool: { id: tool },
      signal: new AbortController().signal,
      status() {},
      cleanup: fn => cleanups.push(fn),
      url: () => "blob:sample",
      show: root => h.container.replaceChildren(root),
      isStandalone: () => false,
      isConnected: () => true,
      onSendToHost,
    }, [new File([], "example.mp4", { type: "video/mp4" })]);
  }
  const send = h.findBtn("Send to chat");
  const copy = h.findBtn(tool === "find-moments" ? "Copy timestamps" : "Copy");
  assert.ok(send && !send.hidden && !send.disabled);
  return { ...h, send, copy };
}

for (const tool of ["find-moments", "identify-speakers"]) {
  test(`${tool} chat handoff`, async suite => {
    checkReports(suite, tool);
    await suite.test("refusal never turns Use Copy into another send", async t => {
      const calls = [];
      const h = await openResult(t, tool, payload => {
        calls.push(payload);
        return false;
      });
      const { send, copy } = h;
      assert.equal(calls.length, 0);
      await send.onclick();
      assert.equal(send.textContent, "Use Copy");
      await send.onclick();
      assert.equal(calls.length, 1);
      assert.equal(send.disabled, true);
      assert.equal(h.entries.filter(e => e.action === "host.send_context").length, 1);
      assert.deepEqual(h.copied, []);
      assert.equal(copy.disabled, false);
      await copy.onclick();
      assert.equal(copy.textContent, "Copied");
      assert.equal(h.copied.length, 1);
      assert.match(h.copied[0], /\d+:\d\d/);
      assert.ok(calls[0].summary.includes(h.copied[0].trim()));
      assert.equal(calls.length, 1);
    });

    await suite.test("rejected sends unlock for an explicit retry, Sent cannot resend", async t => {
      let calls = 0;
      const { send } = await openResult(t, tool, async () => {
        if (++calls === 1) throw new Error("Host disconnected");
        return true;
      });
      await send.onclick();
      assert.equal(send.ariaBusy, "false");
      assert.equal(send.textContent, "Use Copy");
      t.mock.timers.tick(2000);
      assert.equal(calls, 1);
      assert.equal(send.textContent, "Send to chat");
      assert.equal(send.disabled, false);
      await send.onclick();
      assert.equal(send.textContent, "Sent");
      await send.onclick();
      assert.equal(calls, 2);
    });

    await suite.test("detached controls cannot send and can be used again after reattachment", async t => {
      const pending = Promise.withResolvers();
      let calls = 0;
      const { body, container, send, entries } = await openResult(t, tool, () => {
        calls++;
        return pending.promise;
      });
      const detached = document.createElement("div");
      detached.append(container);
      assert.equal(send.isConnected, false);
      send.click();
      assert.equal(calls, 0);
      assert.ok(!entries.some(e => e.action === "host.send_context"));

      body.append(container);
      const sent = send.onclick();
      assert.equal(calls, 1);
      detached.append(container);
      pending.resolve(true);
      await sent;
      assert.equal(send.textContent, "Send to chat");
      assert.equal(send.ariaBusy, "false");
      body.append(container);
      assert.equal(send.disabled, false);
      assert.equal(calls, 1);
      await send.onclick();
      assert.equal(calls, 2);
      assert.equal(send.textContent, "Sent");
    });

    await suite.test("pending send stays locked through edits and cannot mark the new result sent", async t => {
      const pending = Promise.withResolvers();
      const calls = [];
      const h = await openResult(t, tool, payload => {
        calls.push(payload);
        return pending.promise;
      });
      const { send } = h;
      send.click();
      send.click();
      assert.equal(calls.length, 1);
      assert.equal(send.disabled, true);
      if (tool === "find-moments") h.findBtn("±5s").click();
      else h.renameFirst("Presenter");
      assert.equal(send.disabled, true);
      assert.equal(send.textContent, "Sending…");
      send.click();
      pending.resolve(true);
      await settle();
      assert.equal(calls.length, 1);
      assert.equal(send.textContent, "Send to chat");
      assert.equal(send.disabled, false);
      await send.onclick();
      assert.equal(calls.length, 2);
      assert.notDeepEqual(calls[1].structured, calls[0].structured);
    });
  });
}
