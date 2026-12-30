import { createTranscribeTool } from "../src/tools/transcribe.js";
import { createVoiceHarness } from "./voice-harness.mjs";

export const stub = (t, globals) => {
  Object.assign(globalThis, globals);
  t.after(() => { for (const name in globals) delete globalThis[name]; });
};
export const note = () => new File([new Uint8Array(64)], "note.mp3", { type: "audio/mpeg" });

// The real Speech to Text panel on the voice harness's page, with a stand-in
// model and decoder. `heard` is what the model hears in every file.
export function openPanel(t, { site = false, decode = () => {}, host } = {}) {
  const panel = { heard: "Maple Harbor opens at nine." };
  // As a chat closes it, before the harness takes the page away. dispose() alone leaves a recording's timers running.
  t.after(() => { panel.tool?.onDeactivate(); panel.tool?.dispose(); });
  createVoiceHarness(t, { chat: !site, workerBehavior(worker, { input }) {
    if (!input.prepare && panel.failure) worker.onmessage({ data: { error: panel.failure } });
    else worker.onmessage({ data: { result: input.prepare ? {} : { text: typeof panel.heard === "function" ? panel.heard(input) : panel.heard } } });
  } });
  // What this panel asks of a page and the voice panel does not.
  const create = document.createElement;
  document.createElement = tag => Object.assign(create(tag), { style: { setProperty() {}, removeProperty() {} } });
  document.hasFocus = () => true;
  Object.assign(Object.getPrototypeOf(create("p")), {
    paused: true, pause() {},
    after(node) { this.before(node); node.before(this); },
  });
  if (site) stub(t, { __SITE_BUILD__: true });
  stub(t, { getComputedStyle: () => ({}), OfflineAudioContext: class {
    async decodeAudioData(bytes) {
      decode(bytes);
      return { numberOfChannels: 1, length: 16000, getChannelData: () => new Float32Array(16000).fill(0.1) };
    }
  } });
  const container = create("main");
  panel.$ = selector => container.querySelector(selector);
  let idle;
  panel.tool = createTranscribeTool({ container, appEl: create("div"), ...host, isStandalone: () => site,
    onBusyChange: busy => busy || idle?.(),
    browserLink: () => Object.assign(create("a"), { textContent: "tooldrawer.app" }) });
  // Resolves when the panel is done with the file.
  panel.drop = file => new Promise(resolve => {
    idle = resolve;
    panel.$("#tx-drop").dispatchEvent({ type: "drop", preventDefault() {}, dataTransfer: { files: [file] } });
  });
  return panel;
}
