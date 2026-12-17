// Keep first: it must run before any module builds a zod schema.
import "./zod-jitless.js";
import { localWorker, dataAudio, nativeQueue, hintVoice } from "./grok-voice.js";
import { connectHost } from "./host-input.js";
import { App } from "@modelcontextprotocol/ext-apps";
import { boot } from "./app.js";

import { installHostDownloads } from "./host-download.js";

const app = new App({ name: "tooldrawer", version: "0.4.1" }, {});
if (self !== top) installHostDownloads(app);
// Capture needs a top-level browser tab. Pass only the validated video ID.
async function mountTabAudio({ importer, browserLink }) {
  if (/Android|iPhone|iPad/.test(navigator.userAgent)) return;
  const slot = document.createElement("div");
  importer.before(slot);
  return {
    update(id, disabled) {
      slot.hidden = !id || disabled;
      if (slot.hidden) return;
      const link = browserLink();
      link.href = "https://tooldrawer.app/youtube#youtube=" + id;
      link.textContent = "Transcribe tab audio in desktop Chrome or Edge";
      slot.replaceChildren(link);
    },
  };
}

const grokVoice = {
  localWorker, nativeQueue, hintVoice,
  dataAudio,
  matches: () => location.protocol === "sand-mcp-app:" || /^grok([ -]?bot)?$/i.test(app.getHostVersion()?.name),
};
// The resource shell inflates its stylesheet while these modules initialize.
// Same-origin website panels load a cached stylesheet link directly.
(globalThis.toolDrawerStyles || Promise.resolve()).then(() => { boot(app, { connectHost, mountTabAudio, grokVoice }); });
