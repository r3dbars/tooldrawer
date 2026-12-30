import test from "node:test";
import assert from "node:assert/strict";
import { createVoiceHarness, flush } from "./voice-harness.mjs";

test("focus after a slow website tool switch", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(""));
  const { tool, container } = createVoiceHarness(t, { search: "?td_probe=audit" });
  await flush();
  navigator.onLine = false;
  globalThis.__SITE_BUILD__ = true;
  globalThis.MutationObserver = class { disconnect() {} };
  t.after(() => { delete globalThis.__SITE_BUILD__; delete globalThis.MutationObserver; });

  const nodes = new Map();
  const byId = document.getElementById = id => {
    if (!nodes.has(id)) nodes.set(id, Object.assign(document.createElement("div"), { id }));
    return nodes.get(id);
  };
  byId("app").innerHTML = '<div class="tool-info"></div>';
  byId("intro").querySelector = () => document.createElement("h1");
  const panels = byId("tool-panels"), voice = document.createElement("main");
  voice.dataset.panel = "voice";
  voice.append(container);
  panels.append(voice);
  // Teach the stand-in page the shell's panel selector and focus behavior.
  voice.matches = selector => selector === "main[data-panel]";
  const query = panels.querySelectorAll.bind(panels);
  panels.querySelectorAll = s => query(s === "main[data-panel]" ? "main" : s);
  // Hiding the editor blurs it immediately. A button can still have focus
  // just after its parent panel is hidden.
  let focused;
  Object.getPrototypeOf(voice).focus = function () { focused = this; };
  Object.defineProperty(document, "activeElement", { get: () => focused?.hidden ? document.body : focused });

  const { state, setActiveTab, switchBtn } = await import("../src/ui/app.js");
  const { toolById } = await import("../src/tools/registry.js");
  const target = toolById("transcribe"), mount = target.mount;
  t.after(() => { target.mount = mount; });
  state.standalone = true;
  state.mountedTools.set("voice", tool);
  t.mock.timers.enable({ apis: ["setTimeout"] });

  async function check(name, whileLoading, expected, { background, activate } = {}) {
    await t.test(name, async sub => {
      state.activeTab = "voice";
      voice.hidden = false;
      document.hasFocus = () => !background;
      // In the single-file registry loadTool resolves on the next microtask.
      target.mount = null;
      setActiveTab(target.id, true);
      switchBtn.focus();
      t.mock.timers.tick(300);
      assert.equal(byId("toolSwitchName").textContent, "Opening…");
      assert.equal(state.activeTab, "voice");
      whileLoading();
      const restore = sub.mock.method(switchBtn, "focus");
      target.mount = ({ container }) => {
        sub.after(() => { container.remove(); state.mountedTools.delete(target.id); });
        return { onActivate: activate };
      };
      await flush();
      assert.equal(state.activeTab, target.id);
      assert.equal(voice.hidden, true);
      assert.equal(document.activeElement.id, expected.id);
      assert.equal(restore.mock.callCount(), expected === switchBtn ? 1 : 0);
      if (expected === switchBtn) assert.deepEqual(restore.mock.calls[0].arguments, [{ preventScroll: true }]);
    });
  }

  const play = container.querySelector("#v-playBtn"), sound = byId("sound");
  const focusPlay = () => play.focus();
  await check("the hidden panel still holds focus", focusPlay, switchBtn);
  await check("deactivation closes the focused editor", () => {
    container.querySelector("#v-editBtn").click();
    assert.equal(document.activeElement.id, "v-editor");
  }, switchBtn);
  await check("focus moved to the sound button during the wait", () => sound.focus(), sound);
  await check("no control had focus", () => document.body.focus(), document.body);
  await check("the new tool moved focus", focusPlay, sound, { activate: () => sound.focus() });
  await check("the tab is in the background", focusPlay, play, { background: true });
});
