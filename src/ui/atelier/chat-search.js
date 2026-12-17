import { takeAudio } from "../handoff.js";
import { rank } from "./rank.client.js";
import { browseTools } from "../browse-tools.js";
import { metric, startMetrics } from "../metrics.js";
import { classifyIntent } from "../../tools/intent-category.js";

const tools = JSON.parse(document.getElementById("catalog").textContent);
const trigger = document.querySelector("[data-search]");
const dialog = document.getElementById("find");
const input = dialog.querySelector("input");
const results = dialog.querySelector("#results");
const status = document.createElement("span");
status.className = "sr";
status.setAttribute("role", "status");
dialog.append(status);
trigger.setAttribute("aria-haspopup", "dialog");
trigger.setAttribute("aria-controls", "find");
trigger.setAttribute("aria-keyshortcuts", "Control+k Meta+k");
input.setAttribute("aria-controls", "results");

startMetrics("home");
let current = 0;
let pending = false;
function report() {
  if (!pending || !input.value.trim()) return;
  pending = false;
  const matches = results.childElementCount;
  metric("action_taken", matches ? "search_hit" : "search_empty", {
    matches, intent: classifyIntent(input.value),
  });
}

function select(index) {
  const rows = results.children;
  if (!rows.length) return;
  rows[current]?.removeAttribute("aria-current");
  current = (index + rows.length) % rows.length;
  const link = rows[current];
  link.setAttribute("aria-current", "true");
  link.scrollIntoView({ block: "nearest" });
  status.textContent = link.innerText + ", " + (current + 1) + " of " + rows.length;
}

function render() {
  const list = rank(tools, input.value);
  results.replaceChildren(...list.map(tool => {
    const link = document.createElement("a");
    link.href = tool.path;
    link.addEventListener("click", () => {
      report();
      metric("action_taken","tool_card",{tool:tool.id,rank:[...results.children].indexOf(link)+1});
    });
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("width", "20");
    icon.setAttribute("height", "20");
    const use = document.createElementNS(icon.namespaceURI, "use");
    use.setAttribute("href", "#tool-" + tool.id);
    icon.append(use);
    const category = document.createElement("small");
    category.textContent = tool.category;
    link.append(icon, tool.name, category);
    return link;
  }));
  results.scrollTop = 0;
  if (list.length) select(0);
  else status.textContent = results.textContent = "No matching tools. Try “audio” or “image”.";
}

function openSearch() {
  input.value = "";
  pending = false;
  dialog.showModal();
  render();
  input.focus();
}

trigger.addEventListener("click", openSearch);
dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
dialog.querySelector(".browse").addEventListener("click", e => browseTools(e, input.value));
dialog.addEventListener("click", e => {
  if (e.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
    dialog.close();
});
input.addEventListener("blur", report);
input.addEventListener("input", () => {
  pending = true;
  render();
});
input.addEventListener("keydown", e => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    select(current + (e.key === "ArrowDown" ? 1 : -1));
  } else if (e.key === "Enter") {
    e.preventDefault();
    report();
    results.children[current]?.click();
  } else if (e.key === "Escape") {
    e.preventDefault();
    dialog.close();
  }
});
document.addEventListener("keydown", e => {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229 || e.altKey ||
      e.target.isContentEditable || e.target.closest?.("input,textarea,select,[role=textbox],[role=searchbox],[role=combobox]") ||
      document.querySelector("dialog[open]")) return;
  const command = e.ctrlKey || e.metaKey;
  if (command ? e.key.toLowerCase() === "k" : e.key === "/") {
    e.preventDefault();
    openSearch();
  }
});

void takeAudio().catch(() => {});

const setup = document.querySelector("td-add-to-ai");
document.addEventListener("demo-state", e => {
  const tool = e.target.dataset?.tool;
  if (["voice","transcribe","clean-audio","cutout","upscale"].includes(tool) &&
      ["shown","failed","loading-model","working","playing","done","error"].includes(e.detail))
    metric("demo", e.detail, {tool});
});
setup.addEventListener("install-open", ({detail:target}) => {
  if (["chatgpt","claude","grok","vscode","lmstudio"].includes(target)) metric("action_taken","install_open",{target});
});
setup.addEventListener("setup-copy", ({detail}) => {
  const target = detail?.target === "url" ? "mcp" : detail?.target;
  if (["mcp","claude-code","codex","gemini"].includes(target)) metric("action_taken",detail.ok ? "copied" : "copy_failed",{target});
});
const seen = new IntersectionObserver(entries => {
  if (!entries.some(x => x.isIntersecting)) return;
  seen.disconnect();
  metric("action_taken","setup_seen");
});
seen.observe(setup);
function reportHost(target) {
  metric("action_taken", "setup_host", { target });
}
setup.addEventListener("tabchange", ({ detail }) => {
  const tab = detail?.tab;
  if (!["chatgpt", "claude", "code"].includes(tab)) return;
  history.replaceState(history.state, "", "#add-" + tab);
  reportHost(tab);
});
const initialHost = /^#add-(chatgpt|claude|code)$/.exec(location.hash)?.[1];
if (initialHost) reportHost(initialHost);

function checkHash() {
  const hash = location.hash.slice(1);
  if (hash === "drawer") document.getElementById("drawer").focus({ preventScroll: true });
  if (hash === "connect") location.replace("#add");
  if (hash === "add-agents") location.replace("#add-code");
  if (["how", "explainer"].includes(hash)) location.replace("#faq");
  const tour = /^(story(?:-.*)?|again|audio-sample|edit-demo|examples|hide-address|redact-sample|narrate|voice|lemon|receipts|more-tools)$/.test(hash);
  if ((tour || hash.startsWith("show-")) && !document.getElementById(hash)) {
    const url = new URL(location.href);
    url.searchParams.set(tour ? "tour" : "atelier", "1");
    location.replace(url);
    return;
  }
  if (location.hash !== "#find") return;
  history.replaceState(history.state, "", location.pathname + location.search);
  trigger.focus();
  openSearch();
}
window.addEventListener("hashchange", checkHash);
checkHash();
