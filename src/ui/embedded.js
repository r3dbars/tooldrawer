import { localWorker, dataAudio } from "./grok-voice.js";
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
  let lastId;
  return {
    update(id, disabled) {
      slot.hidden = !id || disabled;
      if (slot.hidden || lastId === id) return;
      lastId = id;
      const link = browserLink();
      link.href = "https://tooldrawer.app/transcribe#youtube=" + id;
      link.textContent = "Transcribe tab audio in desktop Chrome or Edge";
      slot.replaceChildren(link);
    },
  };
}

const grokVoice = {
  localWorker,
  dataAudio,
  matches: () => location.protocol === "sand-mcp-app:" || /^grok([ -]?bot)?$/i.test(app.getHostVersion()?.name),
};
boot(app, { connectHost, mountTabAudio, grokVoice });
