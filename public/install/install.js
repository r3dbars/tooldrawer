// Install page: client tabs and Copy keys. Without this script every client
// stays listed in order and the commands remain selectable text.
import { copyText, idFromHash, moveIndex } from "./logic.js";

const status = document.getElementById("copy-status");
const tabs = [...document.querySelectorAll('[role="tab"]')];
const ids = tabs.map(tab => tab.getAttribute("aria-controls"));
const agent = document.getElementById("agent");
const agents = [...agent.options].map(option => option.value);
const privacy = document.getElementById("privacy");

function select(id, focus = false) {
  tabs.forEach((tab, i) => {
    const on = ids[i] === id;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    document.getElementById(ids[i]).hidden = !on;
    if (on && focus) tab.focus();
  });
  document.querySelector(".agent-only").hidden = agent.value === "terminal";
  privacy.hidden = id !== "chatgpt" && id !== "claude";
  for (const name of agents) document.getElementById(name).hidden = name !== agent.value;
}

function openHash() {
  const client = location.hash === "#cli" ? "terminal" : idFromHash(location.hash, agents);
  if (client) agent.value = client;
  else agent.value = "any";
  select(client ? "agents" : idFromHash(location.hash, ids) || "chatgpt");
}

const agentHash = () => agent.value === "any" ? "agents" : agent.value;

function activate(index, focus) {
  select(ids[index], focus);
  history.replaceState(null, "", "#" + (ids[index] === "agents" ? agentHash() : ids[index]));
}

tabs.forEach((tab, i) => {
  const panel = document.getElementById(ids[i]);
  panel.setAttribute("role", "tabpanel");
  panel.setAttribute("aria-labelledby", tab.id);
  tab.addEventListener("click", () => activate(i, false));
  tab.addEventListener("keydown", event => {
    const next = moveIndex(event.key, i, tabs.length);
    if (next < 0) return;
    event.preventDefault();
    activate(next, true);
  });
});

agent.addEventListener("change", () => {
  select("agents");
  history.replaceState(null, "", "#" + agentHash());
});
openHash();
addEventListener("hashchange", () => {
  openHash();
  // The hash may point to a panel that was hidden during native anchor
  // scrolling. Keep the chosen tab visible after switching instructions.
  if (idFromHash(location.hash, ids)) {
    document.querySelector('[role="tablist"]').scrollIntoView({ block: "nearest", behavior: "instant" });
  }
});
agent.closest("label").hidden = false;
document.querySelector('[role="tablist"]').hidden = false;
document.body.classList.add("tabbed");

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
  const code = pre.querySelector("code");
  code.replaceChildren(...code.textContent.split(/(\s+)/).filter(Boolean).map(part => {
    if (!part.trim()) return part;
    const word = document.createElement("span");
    word.className = "word";
    word.textContent = part;
    return word;
  }));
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

// Keep the instructions readable when scripts or clipboard access are unavailable.
const chatSteps = document.getElementById("chat-steps");
const promptDetails = document.getElementById("prompt-details");
const chat = document.getElementById("open-chatgpt");
const promptButton = document.getElementById("copy-prompt");
chatSteps.open = promptDetails.open = false;
promptButton.hidden = false;
chat.textContent = "Copy URL & open ChatGPT";

async function copySetup(pre) {
  const text = copyText(pre.textContent);
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  // Private HTTP previews may lack the async clipboard API.
  selectContents(pre);
  if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
  getSelection().removeAllRanges();
}

chat.addEventListener("click", async event => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const url = document.getElementById("mcp-url");
  chatSteps.open = true;
  // Keep native new-tab navigation in the original click gesture.
  try {
    await copySetup(url);
    announce("ToolDrawer URL copied.");
  } catch {
    selectContents(url);
    chat.textContent = "Open ChatGPT";
    chatSteps.querySelector("summary").textContent = "Copy the URL below, then paste it in ChatGPT.";
    announce("Copy was blocked. Copy the selected URL.");
    url.scrollIntoView({ block: "center" });
  }
});

promptButton.addEventListener("click", async () => {
  const prompt = document.getElementById("setup-prompt");
  const wasOpen = promptDetails.open;
  try {
    if (!navigator.clipboard) promptDetails.open = true;
    await copySetup(prompt);
    promptDetails.open = wasOpen;
    promptButton.textContent = "Copied. Paste into your agent.";
  } catch {
    promptDetails.open = true;
    selectContents(prompt);
    promptButton.textContent = "Copy the selected prompt below";
  }
  announce(promptButton.textContent);
});
