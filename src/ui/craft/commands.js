import { actionsFor } from "./actions.js";
import { glyph } from "./glyph.js";
import { shortcutsFor, ariaKeys } from "./shortcuts.js";
import { installFeedback } from "./feedback.js";
import { installSkip } from "./skip.js";
import { control } from "../metrics.js";
import { sheetOpened } from "../sheet-back.js";
import { cross, openHelp } from "./guide.js";
export { layoutGuide } from "./guide.js";

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
const shortcut = mod + " ⇧ K";
// A phone or tablet has no key to hint at.
const touch = matchMedia("(hover: none) and (pointer: coarse)").matches;
const panel = () => document.querySelector("#tool-panels > main[data-panel]:not([hidden])");
// An IME can still send 229 on the key that confirms a candidate after compositionend.
const composing = (e) => e.isComposing || e.keyCode === 229;

export function install() {
  installSkip();
  const cue = installFeedback();
  document.addEventListener("td-result", () => cue("success"));
  // Nothing can play before a click or a dropped file's result. The file installs itself once.
  const space = () => { import("../space-key.js").catch(() => {}); };
  for (const type of ["click", "td-result"]) document.addEventListener(type, space, { once: true });
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.id = "td-actions";
  trigger.setAttribute("aria-label", "Actions");
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-keyshortcuts", "Meta+Shift+K Control+Shift+K");
  trigger.title = "Actions (" + shortcut + ")";
  trigger.innerHTML = glyph("drawer") + `<span>Actions</span><kbd>${shortcut}</kbd>`;
  document.getElementById("standaloneBar").append(trigger);

  const dialog = document.createElement("dialog");
  dialog.id = "td-commands";
  dialog.setAttribute("aria-label", "Actions");
  dialog.innerHTML = `<div class="td-filter"><span></span>
    <input autofocus type="search" placeholder="Find an action…" autocomplete="off" spellcheck="false"
      role="combobox" aria-label="Find an action" aria-autocomplete="list" aria-expanded="true" aria-controls="td-list">
    <button aria-label="Close actions" data-close${touch ? ` class="x-btn">${cross}` : ">Esc"}</button></div>
    <div id="td-list" role="listbox" aria-label="Available actions"></div>
    <p role="status" hidden>No matching actions</p>
    <details><summary>Keyboard shortcuts</summary><div></div></details>`;
  document.body.append(dialog);
  const input = dialog.querySelector("input");
  const list = dialog.querySelector("#td-list");
  const tips = dialog.querySelector("details");
  tips.hidden = touch;
  const switcher = document.getElementById("toolSwitch");
  let items, filtered, current, source, closed;
  // Which tool's menu, by its fixed panel id. Never the action names or the filter text.
  const tool = () => source?.dataset.panel;
  const close = () => {
    if (!dialog.open) return;
    control("atelier.actions_close", { tool: tool() });
    dialog.close();
  };

  function select(i) {
    list.children[current]?.setAttribute("aria-selected", "false");
    input.removeAttribute("aria-activedescendant");
    if (!filtered.length) return;
    current = (i + filtered.length) % filtered.length;
    const option = list.children[current];
    option.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest" });
  }
  function choose(i) {
    const action = filtered?.[i];
    if (!action || !dialog.open) return;
    control("atelier.actions_choose", { tool: tool(), index: i + 1, count: filtered.length });
    dialog.close();
    // State can change during a download. Only run an action still available now.
    if (!source || source !== panel()) return;
    if (action.run) return action.run();
    if (actionsFor(source).some((a) => a.button === action.button && a.name === action.name)) {
      action.button.click();
    }
  }
  function filter() {
    const terms = input.value.trim().toLowerCase().split(/\s+/);
    filtered = items.filter((a) => terms.every((t) => a.name.toLowerCase().includes(t)));
    list.replaceChildren(
      ...filtered.map(({ name, keys }, i) => {
        const option = document.createElement("div");
        option.id = "td-option-" + i;
        option.setAttribute("role", "option");
        option.setAttribute("aria-label", name);
        // The label hides the key hint, so name the shortcut for screen readers.
        if (keys) option.setAttribute("aria-keyshortcuts", ariaKeys(keys));
        option.textContent = name;
        if (keys && !touch) {
          const hint = document.createElement("kbd");
          hint.textContent = keys;
          option.append(hint);
        }
        option.onclick = () => choose(i);
        return option;
      }),
    );
    dialog.querySelector("p").hidden = !!filtered.length;
    select(0);
  }
  function open() {
    if (document.querySelector("dialog[open]") || switcher.ariaExpanded === "true") return;
    source = panel();
    if (!source) return;
    const tool = source.dataset.panel;
    dialog.querySelector(".td-filter span").innerHTML = glyph(tool);
    items = actionsFor(source);
    if (tool === "voice") {
      const play = items.find((item) => item.button.id === "v-playBtn");
      if (play && source.querySelector("#v-editor")?.hidden) play.keys = "Space";
      const picker = source.querySelector("details.voices");
      if (picker?.getClientRects().length)
        items.push({
          name: "Change voice",
          run() {
            picker.open = true;
            const selected = picker.querySelector('[aria-checked="true"]') || picker.querySelector("summary");
            selected.focus();
            selected.scrollIntoView({ block: "nearest" });
          },
        });
    }
    const field = source.querySelector("#v-editor, #tx-editor");
    if (field?.getClientRects().length && !field.matches(":disabled") && !field.closest("[inert]"))
      items.unshift({ name: "Focus text field", run: () => field.focus() });
    items.push({ name: "Switch tool", keys: mod + " K", run: () => switcher.click() });
    const guide = document.querySelector("#tool-guide:not([hidden])");
    if (guide && guide.dataset.tool === tool)
      items.push({
        name: "How to use this tool",
        run() {
          const help = guide.closest("dialog");
          if (help) return openHelp();
          const details = guide.querySelector(":scope > details");
          if (details) details.open = true;
          const title = guide.querySelector("summary,h2") || guide;
          if (title.tagName !== "SUMMARY") title.tabIndex = -1;
          title.focus();
          title.scrollIntoView({ block: "start" });
        },
      });
    const hints = [[shortcut, "Actions"], [mod + " K", "Switch tool"], ...shortcutsFor(tool)];
    tips.open = false;
    tips.querySelector("div").replaceChildren(
      ...hints.map(([keys, label]) => {
        const row = document.createElement("div"),
          kbd = document.createElement("kbd");
        kbd.textContent = keys;
        row.append(label, kbd);
        return row;
      }),
    );
    input.value = "";
    dialog.showModal();
    closed = sheetOpened(close);
    filter();
    input.focus();
  }
  trigger.onclick = () => {
    open();
    if (dialog.open) control("atelier.actions_open", { tool: tool() });
  };
  dialog.querySelector("button").onclick = close;
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  });
  dialog.addEventListener("cancel", () => control("atelier.actions_close", { tool: tool() }));
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    closed?.();
    input.value = "";
    source = items = filtered = null;
  });
  input.oninput = filter;
  input.onkeydown = (e) => {
    if (!dialog.open || composing(e) || !["Enter", "ArrowUp", "ArrowDown", "Escape"].includes(e.key)) return;
    // Shift extends the search selection, including with Ctrl or Command.
    if (e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) return;
    e.stopPropagation();
    e.preventDefault();
    if (e.key === "Escape") {
      cue("close");
      close();
    } else if (e.key === "Enter") choose(current);
    else select(current + (e.key === "ArrowUp" ? -1 : 1));
  };
  window.addEventListener(
    "keydown",
    (e) => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        composing(e) ||
        e.altKey ||
        !e.shiftKey ||
        !(e.metaKey || e.ctrlKey) ||
        e.key.toLowerCase() !== "k" ||
        document.querySelector("dialog[open]")
      )
        return;
      e.preventDefault();
      open();
      if (dialog.open) {
        cue("open");
        control("atelier.actions_shortcut", { tool: tool() });
      }
    },
    true,
  );
}
