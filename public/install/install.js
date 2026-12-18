// Install page: client tabs and Copy keys. Without this script every client
// stays listed in order and the commands remain selectable text.
import { copyText, idFromHash, moveIndex } from "./logic.js";

const STORE = "td-install-client";
const status = document.getElementById("copy-status");
const tablist = document.querySelector('[role="tablist"]');
const tabs = tablist ? [...tablist.querySelectorAll('[role="tab"]')] : [];
const panels = tabs.map((tab) => document.getElementById(tab.getAttribute("aria-controls")));
const ids = panels.map((panel) => panel.id);

function remembered() {
  try {
    return localStorage.getItem(STORE);
  } catch {
    return null;
  }
}

function remember(id) {
  try {
    localStorage.setItem(STORE, id);
  } catch {}
}

function select(index, { focus = false, save = false } = {}) {
  tabs.forEach((tab, i) => {
    const on = i === index;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    panels[i].hidden = !on;
  });
  if (focus) tabs[index].focus();
  if (save) {
    remember(ids[index]);
    history.replaceState(null, "", "#" + ids[index]);
  }
}

if (tabs.length && panels.every(Boolean)) {
  panels.forEach((panel, i) => {
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tabs[i].id);
    panel.tabIndex = -1;
  });
  tablist.hidden = false;
  document.body.classList.add("tabbed");

  const start = idFromHash(location.hash, ids) || idFromHash(remembered(), ids) || ids[0];
  select(ids.indexOf(start));

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => select(i, { save: true }));
    tab.addEventListener("keydown", (event) => {
      const next = moveIndex(event.key, i, tabs.length);
      if (next < 0) return;
      event.preventDefault();
      select(next, { focus: true, save: true });
    });
  });

  addEventListener("hashchange", () => {
    const id = idFromHash(location.hash, ids);
    if (id) select(ids.indexOf(id));
  });
}

function announce(text) {
  if (!status) return;
  status.textContent = "";
  // A fresh node change makes screen readers repeat the same message.
  requestAnimationFrame(() => (status.textContent = text));
}

function selectContents(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

const timers = new WeakMap();

function flash(button, label) {
  button.textContent = label;
  button.dataset.state = label === "Copied" ? "done" : "manual";
  clearTimeout(timers.get(button));
  timers.set(
    button,
    setTimeout(() => {
      button.textContent = "Copy";
      delete button.dataset.state;
    }, 1800)
  );
}

for (const box of document.querySelectorAll(".code")) {
  const pre = box.querySelector("pre");
  if (!pre) continue;
  const name = box.closest("[data-client]")?.dataset.client;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy";
  button.textContent = "Copy";
  button.setAttribute("aria-describedby", pre.id);
  box.append(button);
  button.addEventListener("click", async () => {
    const text = copyText(pre.textContent);
    try {
      await navigator.clipboard.writeText(text);
      flash(button, "Copied");
      announce(name ? `Copied the ${name} setup.` : "Copied.");
    } catch {
      selectContents(pre);
      flash(button, "Selected");
      announce("Copy was blocked. The text is selected, so press Control or Command and C.");
    }
  });
}
