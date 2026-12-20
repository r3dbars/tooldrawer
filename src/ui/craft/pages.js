import { installOutcomes } from "./outcomes.js";
import { installDirectory } from "./directory.js";
import { installSkip } from "./skip.js";
import { installFeedback } from "./feedback.js";

installSkip();
if (location.pathname !== "/") {
  installDirectory();
  installFeedback(document.querySelector("footer .foot-links") || document.querySelector("footer"));
}

import { control, metric, startMetrics } from "../metrics.js";
const page = location.pathname.slice(1).replace(/\/$/, "");
if (["tools","docs","support","terms","privacy","pro","compare-apps"].includes(page)) {
  startMetrics(page);
  if (page === "tools") {
    const search = document.querySelector('input[aria-controls="tools"]');
    const visible = () => [...document.querySelectorAll("#tools a.tool:not([hidden])")];
    search?.addEventListener("change", () => {
      if (!search.value.trim()) return;
      const matches = visible().length;
      metric("action_taken", matches ? "search_hit" : "search_empty", {matches});
    });
    document.addEventListener("click", e => {
      const link = e.target.closest?.("#tools a.tool");
      if (link) metric("action_taken","tool_card",{tool:link.dataset.tool,rank:visible().indexOf(link)+1});
      if (e.target.closest?.(".filters button")) metric("action_taken","library_filter",{matches:visible().length});
    });
  }
  if (page === "docs") document.addEventListener("docs-copy", e => {
    metric("action_taken",e.detail ? "copied" : "copy_failed", {target:e.target.matches(".command") ? "code" : "mcp"});
  });
}

if (page === "") {
  startMetrics("home");
  installOutcomes(document.querySelector(".outcomes"));
  const list = document.querySelector(".tool-shortcuts");
  list?.addEventListener("click", event => {
    const card = event.target.closest("a[data-tool-card]");
    if (event.isTrusted && card) {
      control("atelier.featured_tool", { tool: card.dataset.tool, index: [...list.children].indexOf(card) + 1 });
    }
  });
}
