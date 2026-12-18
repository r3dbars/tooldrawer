import { takeAudio } from "../handoff.js";
import { rank } from "./rank.client.js";
import { browseTools } from "../browse-tools.js";
import { metric, startMetrics, control, reportError } from "../metrics.js";
import { classifyIntent } from "../../tools/intent-category.js";

const dialog = document.getElementById("find");
const trigger = document.querySelector("[data-search]");
const input = dialog.querySelector("input");
const results = dialog.querySelector("#results");
const catalogEl = document.getElementById("catalog");
let tools = catalogEl ? JSON.parse(catalogEl.textContent) : null;
let searchDataP = null;
function ensureSearchData() {
  if (tools) return Promise.resolve(tools);
  if (!searchDataP) {
    const src = dialog.dataset.src;
    searchDataP = (src ? import(src) : Promise.resolve({ tools: [], symbols: "" }))
      .then(({ tools: loaded, symbols }) => {
        if (symbols) {
          const defs = document.querySelector("body > svg defs");
          if (defs) {
            const tpl = document.createElement("template");
            tpl.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg">${symbols}</svg>`;
            for (const sym of [...tpl.content.firstChild.children]) {
              if (!document.getElementById(sym.id)) defs.append(sym);
            }
          }
        }
        tools = loaded || [];
        return tools;
      })
      .catch(err => {
        reportError("network", err);
        searchDataP = null;
        return [];
      });
  }
  return searchDataP;
}
// Loose matches for a whole-sentence request are labelled as suggestions.
const hint = document.createElement("p");
hint.className = "find-hint";
hint.textContent = "Suggested tools";
hint.hidden = true;
results.before(hint);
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
  if (!tools) { ensureSearchData().then(() => { render(); report(); }); return; }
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
  if (!tools) {
    ensureSearchData().then(() => { if (dialog.open) render(); });
    return;
  }
  const found = rank(tools, input.value, { suggest: true });
  // A job no tool can finish says so, then offers any related tool.
  const limit = found.boundary;
  const list = limit ? tools.filter(t => limit.instead.includes(t.id)) : found;
  hint.textContent = limit ? limit.message : "Suggested tools";
  hint.hidden = !limit && !list.suggested;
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
  if (list.length) {
    select(0);
    if (limit) status.textContent = limit.message + " " + status.textContent;
    else if (list.suggested) status.textContent = "Suggested tools. " + status.textContent;
  }
  else if (limit) {
    results.textContent = "";
    status.textContent = limit.message;
  }
  else status.textContent = results.textContent = "No matching tools. Try “audio” or “image”.";
}

// how: the control label for what opened search (button, keyboard shortcut or a #find link).
async function openSearch(how) {
  if (!tools) await ensureSearchData();
  if (dialog.open) return;
  input.value = "";
  pending = false;
  render();
  dialog.showModal();
  input.focus();
  if (how) control(how);
}
function closeSearch() {
  if (!dialog.open) return;
  dialog.close();
  control("atelier.search_close");
}

trigger.addEventListener("pointerenter", ensureSearchData, { once: true, passive: true });
trigger.addEventListener("focus", ensureSearchData, { once: true });
trigger.addEventListener("click", () => openSearch("atelier.search_open"));
dialog.querySelector("[data-close]").addEventListener("click", closeSearch);
dialog.querySelector(".browse").addEventListener("click", e => browseTools(e, input.value));
dialog.addEventListener("click", e => {
  if (e.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
    closeSearch();
});
// Escape with focus outside the field (the field handles its own Escape and prevents this).
dialog.addEventListener("cancel", () => control("atelier.search_close"));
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
    const go = () => { report(); results.children[current]?.click(); };
    if (tools) go(); else ensureSearchData().then(() => { render(); go(); });
  } else if (e.key === "Escape") {
    e.preventDefault();
    closeSearch();
  }
});
document.addEventListener("keydown", e => {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229 || e.altKey ||
      e.target.isContentEditable || e.target.closest?.("input,textarea,select,[role=textbox],[role=searchbox],[role=combobox]") ||
      document.querySelector("dialog[open]")) return;
  const command = e.ctrlKey || e.metaKey;
  if (command ? e.key.toLowerCase() === "k" : e.key === "/") {
    e.preventDefault();
    openSearch("atelier.search_shortcut");
  }
});

const sweepAudio = () => { void takeAudio().catch(err => reportError("storage", err)); };
if ("requestIdleCallback" in window) requestIdleCallback(sweepAudio, { timeout: 2500 });
else setTimeout(sweepAudio, 1500);

const setup = document.querySelector("td-add-to-ai");
document.addEventListener("demo-state", e => {
  const tool = e.target.dataset?.tool;
  if (["voice","transcribe","clean-audio","cutout","upscale"].includes(tool) &&
      ["shown","failed","loading-model","working","playing","done","error"].includes(e.detail))
    metric("demo", e.detail, {tool});
});
setup.addEventListener("install-open", ({detail:target}) => {
  if (["chatgpt","claude","lmstudio"].includes(target)) metric("action_taken","install_open",{target});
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
// <td-add-to-ai> reports later hash changes itself (tabchange), once its module has loaded.
// A change that arrives before then is reported when it is defined.
window.addEventListener("hashchange", () => {
  const host = /^#add-(chatgpt|claude|code)$/.exec(location.hash)?.[1];
  if (host && !customElements.get("td-add-to-ai")) customElements.whenDefined("td-add-to-ai").then(() => reportHost(host));
});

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
  openSearch("atelier.search_link");
}
window.addEventListener("hashchange", checkHash);
checkHash();

// Featured tool shortcuts below the chat: which card, never the link itself.
document.querySelector(".tool-shortcuts")?.addEventListener("click", e => {
  if (!e.isTrusted) return;
  const card = e.target.closest?.("a[data-tool-card]");
  if (!card) return;
  const cards = [...e.currentTarget.querySelectorAll("a[data-tool-card]")];
  control("atelier.featured_tool", { tool: card.dataset.tool, index: cards.indexOf(card) + 1 });
});
