// Keep first: it must run before any module builds a zod schema.
import "./zod-jitless.js";
import { localWorker, localSpeech, dataAudio, nativeQueue, hintVoice } from "./grok-voice.js";
import { connectHost, reportHostError } from "./host-input.js";
import { App } from "@modelcontextprotocol/ext-apps";
import { boot } from "./boot.js";

import { installHostDownloads } from "./host-download.js";
import { watchPanel } from "./panel-app.js";
import { panelEvent, reportError, onDiagnostic, diagnosticSummary } from "./metrics.js";
import { hostApp } from "../telemetry/host-app.js";
import { canCompile } from "../tools/capabilities.js";
import { VERSION } from "../version.js";

const app = new App({ name: "tooldrawer", version: VERSION }, {});
// Before boot, so mount, handshake and teardown are timed from the start.
// watchPanel is the only source of td_panel mount, mode and handshake events
// and of the handshake error report in every panel build.
watchPanel(app, { panelEvent, reportError, reportHostError, onDiagnostic, diagnosticSummary, hostApp, canCompile });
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
      link.dataset.tdControl = "panel.tab_audio";
      slot.replaceChildren(link);
    },
  };
}

const grokVoice = {
  localWorker, nativeQueue, hintVoice,
  dataAudio, localSpeech,
  matches: () => location.protocol === "sand-mcp-app:" || /^grok([ -]?bot)?$/i.test(app.getHostVersion()?.name),
};
// The resource shell inflates its stylesheet while these modules initialize.
// Same-origin website panels load a cached stylesheet link directly.
(globalThis.toolDrawerStyles || Promise.resolve()).then(() => { boot(app, { connectHost, mountTabAudio: typeof __DIRECTORY_BUILD__ === "undefined" ? mountTabAudio : undefined, grokVoice }); });
