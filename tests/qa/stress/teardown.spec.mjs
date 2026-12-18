import { test, expect, rpc } from "../fixture.mjs";

test("@mcp @embedded @mic teardown releases the microphone before acknowledging the host", async ({ page, request }) => {
  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  const tool = await rpc(request, "tools/call", { name: "transcribe_audio", arguments: {} });

  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      window.sourceNode = new AudioContext().createMediaStreamDestination();
      window.micTrack = window.sourceNode.stream.getAudioTracks()[0];
      return window.sourceNode.stream;
    };
  });
  await page.goto("/health");
  await page.route("**/*", route => route.abort());
  await page.setContent('<iframe allow="microphone" style="width:100%;height:95vh;border:0"></iframe>');
  await page.evaluate(({ html, tool }) => {
    const frame = document.querySelector("iframe");
    const send = message => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...message }, "*");
    window.late = () => {
      send({ method: "ui/notifications/tool-input", params: { arguments: { tool_id: "voice", text: "Old" } } });
      send({ method: "ui/notifications/host-context-changed", params: { theme: "light" } });
      send({ method: "ui/notifications/tool-cancelled", params: {} });
      return new Promise(resolve => {
        frame.contentWindow.addEventListener("message", e => { if (e.data === "done") resolve(); });
        frame.contentWindow.postMessage("done", "*");
      });
    };
    window.cancelTool = () => send({ method: "ui/notifications/tool-cancelled", params: {} });
    window.teardown = () => send({ id: "close", method: "ui/resource-teardown", params: {} });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      if (method === "ui/notifications/initialized") {
        send({ method: "ui/notifications/tool-result", params: tool });
      } else if (method && id != null) {
        send({ id, result: method === "ui/initialize" ? {
          protocolVersion: params.protocolVersion, hostInfo: { name: "local-qa", version: "1" },
          hostCapabilities: {}, hostContext: {},
        } : {} });
      } else if (!method && id === "close") {
        // Keep the iframe mounted so the browser cannot release the track for the app.
        window.atReply = { response: event.data, track: event.source.micTrack.readyState };
      }
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, tool });

  const record = page.frameLocator("iframe").locator("#tx-recBtn");
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  expect(await record.evaluate(el => {
    const track = el.ownerDocument.defaultView.micTrack;
    return [track.readyState, track.enabled, track.muted];
  })).toEqual(["live", true, false]);

  await page.evaluate(() => window.cancelTool());
  await expect.poll(() => record.evaluate(el => el.ownerDocument.defaultView.micTrack.readyState)).toBe("ended");
  await expect(record).not.toHaveAccessibleName("Stop recording");
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  await page.evaluate(() => window.teardown());
  await page.waitForFunction(() => window.atReply, null, { timeout: 10000 });
  await page.evaluate(() => window.late());
  await expect(record).toBeVisible();
  await expect(page.frameLocator("iframe").locator("html")).not.toHaveAttribute("data-theme", "light");
  expect(await page.evaluate(() => window.atReply)).toEqual({
    response: { jsonrpc: "2.0", id: "close", result: expect.any(Object) }, track: "ended",
  });
});
